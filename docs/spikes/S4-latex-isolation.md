# S4: LaTeX isolation without gVisor

**Yes. An ordinary Docker host can run untrusted builds, with one limit: every build shares the host's kernel.** Run one long-lived worker container with no network at all. Give each build its own slot: a Linux user, a small RAM disk, hard limits, and a Landlock and seccomp sandbox around every process. A small launcher sets this up for each build.

- **Host changes:** none. No `privileged`, no custom seccomp or AppArmor profile, and only two capabilities, both of which Docker grants by default.
- **Result:** of 54 cases, 32 were blocked, 22 ran into a limit or stayed inside the sandbox, and none got through. The honest LaTeX and Typst samples still built.
- **Not covered:** a bug in the Linux kernel. If strangers can sign up, [add gVisor](#when-to-use-gvisor).

Three findings change the plan:

- **latexmk needs a configuration file of ours**, on the desktop too. See [latexmk](#latexmk).
- **`openin_any` no longer does anything** in TeX Live 2026. Only the sandbox stops a build from reading files.
- **The worker should have no network**, not just no internet. It talks to our server through a Unix socket and never to Postgres.

Tested on 23 December 2026 on one Linux x86-64 machine: kernel 7.3.9 with cgroup 2, Docker 29.10.2, Compose 5.8.1, TeX Live 2026, Typst 0.15.1. Statements from documentation carry a link. The prototype and its tests are not in this repository.

## Results

Attacks are either programs that already run inside a build, or LaTeX, Typst and Biber projects. "Limited" means the attack ran, hit a limit or stayed inside the sandbox, and was cleaned up.

| Attack | Recommended | Without Landlock | User per slot only | bubblewrap | Container only |
|---|---|---|---|---|---|
| Read environment and open files of other processes | Blocked | Blocked | Blocked | Blocked | **Not blocked** |
| Read memory of other processes | Blocked | Blocked | Blocked | Blocked | Blocked, but only by a setting of this host |
| List other processes and their command lines | Blocked | **Not blocked** | **Not blocked** | Blocked | **Not blocked** |
| Signal or kill the worker or another build | Blocked | Blocked | Blocked | Blocked | **Not blocked** |
| Read private files of the worker and other builds | Blocked | Blocked | Blocked | Blocked | **Not blocked** |
| Read worker files that everyone may read | Blocked | **Not blocked** | **Not blocked** | Blocked | **Not blocked** |
| Write outside the slot | Blocked | Only its own `/proc` settings | **Not blocked** | Only in its own private root | **Not blocked** |
| Leave something for the next build | Blocked | Blocked | **Not blocked** | Blocked | **Not blocked** |
| Reach the internet, server, database or worker | Blocked | Blocked | **Not blocked**, except the internet and database | Blocked | **Not blocked** |
| Become another user | Blocked | Blocked | Blocked | Blocked | Blocked |
| Run a program file from the project | Blocked | Blocked | Blocked | Blocked | Blocked |
| Trick the worker into publishing another file as the PDF, or into hanging (8 ways) | Blocked | Blocked | Blocked | Blocked | **Not blocked**, 5 of 8 worked |
| TeX and LuaTeX read files outside the project | Blocked | **Not blocked** | **Not blocked** | Blocked | **Not blocked** |
| TeX and LuaTeX run commands, open sockets, write outside | Blocked | Blocked | Blocked | Blocked | Blocked |
| Biber or Typst download something | Blocked | Blocked | **Not blocked** | Blocked | **Not blocked** |
| Use too much memory, disk or files, or print without end | Limited | Limited | Limited | Limited | Limited, sometimes with leftovers |
| Loop, start processes without end, use every core | Limited | Limited | Limited | Limited | Limited |
| Leave processes behind, ignore cancel, crash the launcher | Limited | Limited | Limited | Limited | **Not blocked** |
| Exploit the kernel | Not tested | Not tested | Not tested | Not tested | Not tested |

"Container only" is the control: Docker's own settings, with builds running as the worker's user on a normal network. It shows that the attacks work. "User per slot only" and "bubblewrap" ran on an internal Docker network.

A sixth setup, the recommended one plus a kernel memory limit per slot, gave the same results, and no build went over its limit. gVisor was not tested, because the host must install it.

The 30 sample projects from Q1 also ran in the recommended sandbox. 29 gave the expected success or error. `latex-cjk` failed because this image lacks the `xeCJK` package.

Killing a build took at most 50 ms after cancel and 1 to 3 ms of clean-up. Emptying a slot with 20,000 files took up to 240 ms.

## Compose settings

We ran exactly these settings, with 2 GB instead of 3, and built the pdfLaTeX sample in both slots. The attacks ran with the differences listed below.

```yaml
services:
  worker:
    init: true
    network_mode: none
    read_only: true
    cap_drop: [ALL]
    cap_add: [SETUID, SETGID]
    security_opt: [no-new-privileges:true]
    ipc: none
    mem_limit: 3g
    memswap_limit: 3g # the same number, so no swap
    cpus: 2 # one per slot. Docker refuses more than the host has
    pids_limit: 512
    oom_score_adj: 500
    restart: unless-stopped
    tmpfs:
      - /slots/0:size=256m,nr_inodes=20k,mode=0700,uid=60801,gid=60801,noexec,nosuid,nodev
      - /slots/1:size=256m,nr_inodes=20k,mode=0700,uid=60802,gid=60802,noexec,nosuid,nodev
      - /tmp:size=128m,mode=0700
    volumes: [jobs:/run/jobs]

volumes:
  jobs: # shared with the server, which listens on /run/jobs/server.sock
    driver_opts: { type: tmpfs, device: tmpfs, o: "size=1m,uid=1000,gid=0,mode=0750" }
```

- **Differences in the attack runs:** 4 slots, 2 GB, 4 CPUs, 64 MB for `/tmp`, and no `restart`. The cases that use up memory gave each build 512 MB, except one with three builds at 1 GB. Containers here were limited to 2 GB, so 3 GB is calculated and not tested.
- **CPU:** with 2 slots, 2 CPUs and both slots busy, the worker started a program in 1 ms, and in 12 ms at worst.
- **Memory:** slots × (build memory + slot size) + 256 MB for the worker. Files in a slot count as memory.
- **The server** runs as user 1000 and group 0 here. The worker is root in its container, but without the capability that lets root ignore file permissions. It reaches the socket through group 0, and builds cannot.
- **Secrets:** pass none. The worker needs no database password and no app secret.
- **RAM disks** are the only size limit for files that works everywhere. Docker's own `storage_opt` size [needs XFS with `pquota`](https://docs.docker.com/reference/cli/docker/container/run/#storage-opt) on the host.

Three settings matter most: `network_mode: none`, `cap_drop: [ALL]` with `no-new-privileges`, and one tmpfs per slot.

## Rules for the launcher (W1)

The prototype's launcher is one C program of about 660 lines.

**Slots**

1. A slot is a number. It fixes the user (60801 + slot), the folder (`/slots/<n>`) and the CPU core. Run one build per slot at a time.
2. Use those unusual user numbers. Linux counts processes per user number across the whole host, and [systemd leaves this range free](https://systemd.io/UIDS-GIDS/).
3. Wipe a slot when the worker starts, after every build, and after a launcher crash: kill everything, then empty the folder. If a process or file remains, take the slot out of use. Never hand it on. A container restart also empties the slots.
4. Do every step in a slot as the slot's user and inside the sandbox: unpacking the project, building, collecting output, deleting. Only deleting goes without Landlock, because its first version forbids moving files between folders. The worker's own process never opens a path in a slot.

**Starting a build**, in this order

5. Set `oom_score_adj` to 1000, so the kernel kills a build and not the worker. Then set the limits, nice 19 and the core.
6. Drop to the slot's user, with no extra groups and no capabilities. Set `no_new_privs`.
7. Landlock: allow reading and running the system folders, TeX Live, Typst and Biber. Allow reading and writing the slot, but not running files from it. Allow nothing in `/proc`, `/sys`, `/dev/shm`, the worker's folders or the other slots.
8. seccomp, on top of Docker's own filter: refuse sockets, `io_uring`, shared memory, message queues, `memfd_create`, `ptrace`, namespaces, mounts and changing the CPU core. Answer `clone3` with `ENOSYS`, so that programs fall back to `clone`, whose flags the filter can check.
9. Build the environment from nothing. Close every open file except standard input, output and error. Put no secrets in arguments.

**While it runs and after**

10. Stream the log and count it. Check time and memory every 50 ms, adding up all processes of the slot's user.
11. To kill, a helper takes the slot's user as its *effective* user only, keeps another real and saved user, and calls `kill(-1, SIGKILL)` until nothing is left. The build cannot kill this helper. The launcher is a subreaper, so strays come back to it.
12. Collect output only after the kill. Open the path folder by folder with `O_NOFOLLOW`. Accept only a plain file with one link, up to the size limit. Stream it, because the worker's `/tmp` is small.
13. Keep caches in the slot. Never share a writable cache between projects. Restore a project's auxiliary files (W4) only for that project, through the same unpacking step.
14. If the kernel has no Landlock, keep working, but tell the operator. The table shows what is lost. Keep the worker's files at mode 0600 in any case.

A setuid helper cannot replace the root worker process, because `no-new-privileges` turns setuid off. `setpriv` can set up [Landlock and seccomp](https://man7.org/linux/man-pages/man1/setpriv.1.html) but does not watch, limit or clean up a build.

## Starting limits

| Limit | Value | Why |
|---|---|---|
| Builds at once | 2 | One core each |
| Time | 120 s | Our samples took up to 6 s |
| Memory per build | 1 GB | Our samples used up to 211 MB |
| Address space per process | 4 GB | Stops one huge allocation between two checks |
| Processes | 24 | Our samples used 3. With 64, a build delayed the worker longer |
| Slot size | 256 MB and 20,000 files | |
| One file | 64 MB | |
| Open files | 256 | |
| Log | 4 MB | |
| Collected file | 64 MB | |

These come from small samples. Measure long, real documents in W3 and let the operator change them.

## latexmk

latexmk runs with a small configuration file of ours, as `latexmk -norc -r <our file> …`. With it, latexmk starts its tools without a shell. The pdfLaTeX, XeLaTeX and LuaLaTeX samples built. Test the file with each latexmk version we support.

## TeX's own settings

All measured with TeX Live 2026, outside the sandbox.

| Setting | Effect | Use |
|---|---|---|
| `-no-shell-escape` | `\write18` and Lua's `os.execute` and `io.popen` do nothing | Yes |
| `-norc` | Ignores the project's `.latexmkrc`. Without it, that file ran a command | Yes |
| `openout_any=p` | TeX cannot write outside the project or to dotfiles. This is the default, and latexmk works with it | Yes, set it anyway |
| `openin_any=p` | **Nothing.** All three engines still read files outside the project. [Since 2026 it is ignored](https://tug.org/pipermail/tex-live/2025-December/051965.html) | Do not rely on it |
| `TEXMFOUTPUT` | Adds a second folder that TeX may write to | Leave it out |
| `lualatex --safer` | Stops Lua from reading files, but LuaLaTeX can no longer load its fonts | No |
| `lualatex --nosocket` | No change. Sockets are already off | No |

LuaLaTeX can read and list every file its user can see. Lua cannot write outside the project, run programs, or load C libraries.

Such limits have failed before. LuaTeX before 1.17.0 let a document [run any command](https://www.cve.org/CVERecord?id=CVE-2023-32700) and [open network connections](https://www.cve.org/CVERecord?id=CVE-2023-32668). So assume that a build can run its own code.

## Options that need more from the host

| Option | Needs | Where it matters |
|---|---|---|
| Recommended setup | Nothing. Full strength needs Landlock in the kernel | By their kernel configurations, it is on in Debian [12](https://salsa.debian.org/kernel-team/linux/-/raw/debian/6.1/bookworm/debian/config/config) and [13](https://salsa.debian.org/kernel-team/linux/-/raw/debian/6.12/trixie/debian/config/config), [Ubuntu 22.04](https://git.launchpad.net/~ubuntu-kernel/ubuntu/+source/linux/+git/jammy/plain/debian.master/config/annotations), [Fedora](https://src.fedoraproject.org/rpms/kernel/raw/rawhide/f/kernel-x86_64-fedora.config), [CentOS Stream 9](https://gitlab.com/redhat/centos-stream/rpms/kernel/-/raw/c9s/kernel-x86_64-rhel.config) and [WSL2](https://raw.githubusercontent.com/microsoft/WSL2-Linux-Kernel/linux-msft-wsl-6.6.y/arch/x86/configs/config-wsl). It is off in [LinuxKit](https://raw.githubusercontent.com/linuxkit/linuxkit/master/kernel/6.18.x/config-x86_64). Docker Desktop and Ubuntu 24.04 not checked |
| Kernel memory limit per slot | `security_opt: writable-cgroups=true`, which needs [Docker 28](https://docs.docker.com/engine/release-notes/28/) and cgroup 2 | [Debian 12 and 13](https://packages.debian.org/search?keywords=docker.io&searchon=names&exact=1) package older versions, 20.10.24 and 26.1.5. [Ubuntu 22.04 and later](https://launchpad.net/ubuntu/+source/docker.io-app) package 29.1.3 |
| bubblewrap | A custom seccomp profile everywhere. Also `apparmor=unconfined` or a custom profile, because [Docker's profile forbids mounts](https://github.com/moby/profiles/blob/main/apparmor/template.go) | AppArmor hosts, such as Debian and Ubuntu |
| bubblewrap on Ubuntu 24.04 | Also a host setting, `kernel.apparmor_restrict_unprivileged_userns`. [Reported to fail without it](https://github.com/corbitsdev/corbits-builder/issues/30) | Ubuntu 23.10 and later |
| bubblewrap with a new `/proc` | Also `systempaths=unconfined` | Everywhere |
| gVisor | [runsc installed and registered with Docker](https://gvisor.dev/docs/user_guide/quick_start/docker/) | Everywhere |

No option here needs `privileged`. bubblewrap also worked with it, but adding only `CAP_SYS_ADMIN` was not enough.

**Worth adding later:** the kernel memory limit per slot, switched on when Docker allows it. It ends the short memory peaks described below. Files in the slot then count towards the build's limit.

**Why not bubblewrap?** It blocked about as much as the recommended setup, but the container must first be opened up for it. Builds can then create user namespaces, which [have been used repeatedly to exploit the kernel](https://discourse.ubuntu.com/t/understanding-apparmor-user-namespace-restriction/58007). It fails on common hosts without extra settings, and it still needs the launcher for limits and clean-up.

**Why not a container per build?** It needs the Docker socket, as [Overleaf's sandboxed compiles](https://docs.overleaf.com/on-premises/configuration/overleaf-toolkit/server-pro-only-configuration/sandboxed-compiles) do. Our rules forbid that.

**Networks:** an `internal: true` network is not enough. A process in the worker still reached services on the host, the name server and our server. With `gateway_mode_ipv4=isolated` ([Docker 28](https://docs.docker.com/engine/release-notes/28/)) it reached only the last two. With `network_mode: none` it reached nothing, and the Unix socket still worked. A worker on another machine would need a network. Builds still could not open sockets, but a broken worker process could.

## When to use gVisor

Use it, or a separate machine for the worker, if strangers can sign up, or if the same host holds data that matters more than the builds.

Install runsc on the host, then add `runtime: runsc` to the worker. It adds a second kernel between builds and the host. It does **not** separate builds from each other: they share one gVisor sandbox, which [cannot limit resources between its processes](https://gvisor.dev/docs/user_guide/compatibility/). So the launcher stays as it is.

From its documentation: it [needs Linux 5.9 or later](https://gvisor.dev/docs/user_guide/install/) on x86-64 or ARM64, and it supports [Landlock up to version 3](https://github.com/google/gvisor/blob/master/pkg/sentry/syscalls/linux/linux64.go) and seccomp filters. Its [memory figures in `/proc` are approximate](https://gvisor.dev/docs/architecture_guide/resources/), which matters for rule 10. W6 should run the attacks under it before our guide recommends it.

## Costs

The sandbox adds about 1 ms per build. Times are medians of 3 to 7 builds, or 20 to 50 runs for the small steps, on an AMD Ryzen 9 8945HS.

| | Recommended | With kernel memory limit | User per slot only | bubblewrap | Container only |
|---|---|---|---|---|---|
| Start and stop a build | 1.1 ms | 1.5 ms | 0.8 ms | 8.2 ms | 0.4 ms |
| Unpack, collect, wipe | 2.9, 1.1, 1.4 ms | 2.7, 1.2, 1.3 ms | 2.4, 0.8, 1.2 ms | 2.3, 0.9, 1.2 ms | 2.4, 0.8, 1.0 ms |
| pdfLaTeX sample | 0.70 s | 0.71 s | 0.68 s | 0.71 s | 0.72 s |
| XeLaTeX sample with Biber | 2.71 s | 2.67 s | 2.67 s | 2.76 s | 2.86 s |
| LuaLaTeX sample with Biber | 5.47 s | 5.51 s | 5.39 s | 5.52 s | 5.50 s |
| Typst sample | 0.03 s | 0.04 s | 0.03 s | 0.04 s | 0.03 s |
| Rebuild of the pdfLaTeX sample beside 3 slots full of busy processes | 0.38 s | 0.38 s | 0.36 s | 0.39 s | Not tested |
| The same, with no fixed core per slot | 8.99 s | 6.79 s | 5.11 s | 6.92 s | Not tested |

- **One core per slot is the setting that keeps builds fast.** Without it, one user's build can slow another's by more than ten times.
- **Memory:** the launcher uses less than 0.1 MB of its own per build. A slot takes memory only for the files in it.
- **Image:** 922 MB with a small TeX Live.

## What this does not stop

- **Kernel bugs.** A build that exploits one can take over the worker and the host. The filters only make fewer kernel features reachable.
- **Side channels.** Builds share the CPU and memory. They can measure each other and pass signals.
- **Slowing others down.** A build that starts processes without end delayed the worker's own process starts by up to 0.65 s in the final runs, and by 2.7 s before we lowered the limit from 64 processes to 24. The kernel holds a lock for the whole host while it starts a process. One core and 24 processes per slot reduce this but do not end it.
- **Short memory peaks.** Memory is checked every 50 ms. Builds with a 512 MB limit reached up to 774 MB. Memory in pipes is not seen at all. By default the kernel limits it at about [64 MB per user](https://man7.org/linux/man-pages/man7/pipe.7.html). If the whole container runs out, the kernel kills builds, possibly an honest one.
- **A broken worker process.** It sees every project it builds. It has no network and no database password, but it can send false results to the server.
- **Dangerous output.** A build can produce any PDF. The viewer and the server must treat it as hostile.
- **Reading the image.** Builds can read TeX Live and the system files in the image. Put nothing private there.
- **Code running inside the sandbox.** It can use its slot's time, memory and disk until the limit.

## Not tested

- gVisor, and any kernel exploit.
- Hosts with AppArmor or SELinux. SELinux may block the shared Unix socket.
- Docker Desktop, rootless Docker, user namespace remapping and ARM.
- Old Docker and old kernels. We only told the launcher to act as if Landlock were at version 1, 2 or 3, and all four samples built. By its [published profile](https://github.com/moby/moby/blob/v20.10.24/profiles/seccomp/default.json), Docker 20.10.24 allows Landlock.
- Long, real documents, and many users at once.
- The Q1 sample `latex-cjk`, and CJK fonts in general.
- A worker with 3 GB, and whether `restart: unless-stopped` brings it back.

## Changes for the architecture

I did not edit `ARCHITECTURE.md`. These lines need to change:

1. **Security, "No shell":** latexmk runs with our own configuration file, on the desktop too.
2. **Security, "latexmk runs with `-norc`":** add `-r` with our file.
3. **Compiler, the latexmk manifest:** `"build"` becomes `["latexmk", "-norc", "-r", <our file>, …]`. Manifests need a placeholder for a file that we ship. This affects D4 and D5.
4. **Security, "The server's LaTeX worker":** no network at all, not only no internet. It connects to our server through a Unix socket and has no database password. Each build gets its own user, RAM disk, limits and sandbox.
5. **Security, "gVisor":** it adds a second kernel under the worker. It does not separate builds, so it never replaces the launcher.
6. **Security, new line:** TeX can read any file its user can read. No TeX setting prevents this. On the desktop, a project from someone else can read the user's files and put them into its PDF.
7. **Self-hosting, "Compile worker":** needs about 3 GB of memory for 2 builds at once.
8. **Open risks, 3:** answered by this report.

For the plan:

- **W2:** the Postgres queue stays in the server. The worker asks the server for jobs through the socket.
- **W3:** unpack Biber and build the font caches when the image is built. Biber otherwise unpacks itself and runs from the temporary folder, which the sandbox forbids. It also started in 0.5 s instead of 4 s.
- **W6:** start from the prototype. Run the control first: we found several attacks that passed everywhere only because they were broken.
