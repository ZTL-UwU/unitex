import { chmodSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { expect, test } from "vitest"

import {
  createDriver,
  isInstalled,
  latexmk,
  standIn,
  temporaryFolder,
} from "./harness.ts"

/** Parts of latexmk that our files rely on, with one line for each test. */
const program = (line: string) => `#!/usr/bin/env perl
sub Run_subst {
  my $command = $_[0];
  $command =~ s/%S/$quote$_[3]$quote/;
  ${line}
}
sub kpsewhich { }
sub add_cus_dep { }
for my $i ( 0 .. $#ARGV ) {
  next if $ARGV[$i] ne "-r";
  open( my $file, "<", $ARGV[ $i + 1 ] ) or die;
  local $/;
  my $code = <$file>;
  eval $code;
  die $@ if $@;
}
$quote = '"';
print "done\\n";
`

test.skipIf(!isInstalled("perl")).each([
  ["system($command);", true],
  ["return `$command`;", false],
  ['open( my $out, "$command|" );', false],
  ["exec($command);", false],
  ['$command =~ s/[^ ]+$/"$_[3]"/; system($command);', false],
  ["", false],
])("a latexmk that would use %s", async (line, isSupported) => {
  const folder = temporaryFolder()
  writeFileSync(join(folder, "latexmk"), program(line))
  chmodSync(join(folder, "latexmk"), 0o755)
  const manifest = standIn("compiler.mjs", { build: latexmk.build })
  const driver = createDriver(manifest, { programFolders: [folder] })
  const probed = driver.probe()
  if (isSupported) await expect(probed).resolves.toMatchObject({ missing: [] })
  else await expect(probed).rejects.toThrow("unitex: ")
})
