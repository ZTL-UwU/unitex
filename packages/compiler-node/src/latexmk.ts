import { mkdir, writeFile } from "node:fs/promises"
import { join } from "node:path"

/**
 * Makes latexmk start its tools without a shell. Perl reads this module before
 * latexmk itself, so it applies to every version: latexmk's calls of `system`
 * and the like end up here. Whatever this module does not expect, it refuses.
 */
const perlModule = String.raw`package UnitexLatexmk;
use strict;
use warnings;

# These are for latexmk and not for the tools it starts.
my $lua     = delete $ENV{UNITEX_LUA};
my $allowed = delete $ENV{UNITEX_SHELL_ESCAPE};
my $miktex  = delete $ENV{UNITEX_MIKTEX};
delete @ENV{qw(PERL5LIB PERL5OPT)};

# Every program of MiKTeX takes it. Otherwise a missing package or style can
# open a dialog, or be downloaded. Biber is not one of them.
my $no_installer = '--miktex-disable-installer';

# Stands before and after each file name in a command, in place of a quotation
# mark. No file name can contain it, because nobody can guess it.
my $mark = join '', "\x01", ( map { chr 97 + rand 26 } 1 .. 30 ), "\x01";

# Older versions are refused.
my %oldest = ( biber => '2.22', lualatex => '1.17' );
my %checked;
my $trial;

BEGIN {
    no warnings 'once';
    *CORE::GLOBAL::system = \&run;
    *CORE::GLOBAL::exec   = sub { refuse('cannot use a shell') };
    # Only in latexmk. Perl's own modules run fixed commands, such as pwd.
    *main::readpipe = sub { refuse('cannot use a shell') };
    *main::open     = \&open_file;
    # Without this, Perl warns that latexmk uses the name only once.
    *main::TMP = \my $unused;
}

sub refuse { die "unitex: $_[0]\n" }

sub run {
    refuse('unexpected command') if @_ != 1;
    my @words = words( $_[0] );
    if ($trial) {
        $trial = [@words];
        return 0;
    }
    my $program = program( $words[0] );
    check_version( $words[0], $program );
    splice @words, 1, 0, $no_installer if $miktex && $words[0] ne 'biber';
    splice @words, 1, 0, "--lua=$lua" if $words[0] eq 'lualatex' && !$allowed;
    return CORE::system { $program } @words;
}

# Splits a command at spaces, but leaves each file name whole.
sub words {
    my @parts = split /$mark/, $_[0], -1;
    refuse('this version of latexmk is not supported') if @parts < 3 || !( @parts % 2 );
    my ( @words, $inside );
    my $add = sub {
        if   ($inside) { $words[-1] .= $_[0] }
        else           { push @words, $_[0] }
        $inside = 1;
    };
    while (@parts) {
        my $text = shift @parts;
        while ( $text =~ /\G(?:(\s+)|"([^"]*)"|([^\s"]+))/gc ) {
            if ( defined $1 ) { $inside = 0 }
            else              { $add->( defined $2 ? $2 : $3 ) }
        }
        refuse('unbalanced quotation mark') if ( pos($text) || 0 ) < length $text;
        last if !@parts;
        my $name = shift @parts;
        check_name( $name, !$inside );
        $add->($name);
    }
    return @words;
}

# Refuses names that lead out of the folders of the build.
sub check_name {
    my ( $name, $alone ) = @_;
    no warnings 'once';
    my $path = plain($name);
    my @ours = map { plain($_) } $main::out_dir, $main::aux_dir;
    # Windows does not tell "C:/" from "c:/".
    if ( $^O eq 'MSWin32' ) { $_ = lc for $path, @ours }
    my $ok = $path !~ /[\x00-\x1f]/ && $path !~ m{(?:^|/)\.\.(?:/|$)} && !( $alone && $path =~ /^-/ );
    if ( $path =~ m{^(?:/|[a-z]:)}i ) {
        $ok &&= grep { length && index( "$path/", "$_/" ) == 0 } @ours;
    }
    refuse('unexpected file name') if !$ok;
}

sub plain {
    my $path = defined $_[0] ? $_[0] : '';
    $path =~ tr{\\}{/} if $^O eq 'MSWin32';
    $path =~ s{/+$}{};
    return $path;
}

# Windows would look in the project's folder first.
sub program {
    my $name = $_[0];
    return $name if $^O ne 'MSWin32' || $name =~ m{[/\\]};
    my $file = $name =~ /\.exe$/i ? $name : "$name.exe";
    for my $folder ( split /;/, $ENV{PATH} ) {
        return "$folder/$file" if -f "$folder/$file";
    }
    refuse("$name is not installed");
}

sub check_version {
    my ( $name, $program ) = @_;
    my $oldest = $oldest{$name};
    return if !$oldest || $allowed || $checked{$name}++;
    CORE::open( my $output, '-|', $program, '--version' ) or return;
    my $text = join '', <$output>;
    close $output;
    my ( $major, $minor ) = $text =~ /version:? (\d+)\.(\d+)/i;
    my ( $least, $then ) = split /\./, $oldest;
    return if defined $major && ( $major > $least || $major == $least && $minor >= $then );
    my $label = $name eq 'biber' ? 'Biber' : 'LuaTeX';
    my $found = defined $major ? "this computer has $major.$minor" : 'the version on this computer is unknown';
    refuse("$label $oldest or later is needed, and $found. Install a newer TeX Live or MiKTeX.");
}

# The short form of Perl's "open" takes a command as well as a file name.
sub open_file (*;$@) {
    my ( undef, $mode, @rest ) = @_;
    if ( !@rest ) {
        refuse('cannot use a shell') if $mode =~ /^\s*\||\|\s*$/;
        my ( $kind, $name ) = $mode =~ /^\s*(>>|\+?[<>])?(.*)$/s;
        ( $mode, @rest ) = ( $kind || '<', $name );
    }
    refuse('cannot use a shell') if $mode =~ /\|/;
    if ( defined $_[0] && !ref $_[0] ) {
        no strict 'refs';
        return CORE::open( *{"main::$_[0]"}, $mode, @rest );
    }
    return CORE::open( $_[0], $mode, @rest );
}

sub kpsewhich {
    my @arguments = grep { !/^-/ || /^-format=\w+$/ } @_;
    return () if !grep { !/^-/ } @arguments;
    unshift @arguments, $no_installer if $miktex;
    CORE::open( my $output, '-|', program('kpsewhich'), @arguments ) or return ();
    my @found = <$output>;
    close $output;
    s/\r?\n$// for @found;
    return @found;
}

# Sorts a list of the package "glossaries" with MakeIndex, without a shell.
sub glossary {
    my ( $path, $from, $to, $log ) = @_;
    check_name( $path, 1 );
    return 0 if !-e "$path.ist";
    my ( $folder, $base ) = $path =~ m{^(.*[/\\])?(.*)$}s;
    my ( $style, $input, $output, $transcript ) =
      map { "$mark$base.$_$mark" } 'ist', $from, $to, $log;
    # MakeIndex writes only into the folder that it runs in.
    main::pushd($folder) if defined $folder;
    my $code = run("makeindex -q -s $style -t $transcript -o $output $input");
    main::popd() if defined $folder;
    return $code;
}

# latexmk sets this variable after it has read our configuration file.
sub TIESCALAR { return bless [], shift }
sub FETCH     { return $mark }
sub STORE     { }

# Called from our configuration file, when latexmk's functions exist.
sub attach {
    no warnings qw(once redefine);
    refuse('this version of latexmk is not supported')
      if !defined &main::Run_subst || !defined &main::kpsewhich;
    tie $main::quote, __PACKAGE__;
    *main::kpsewhich = \&kpsewhich;
    if ( my $show = defined &main::warn_running && \&main::warn_running ) {
        *main::warn_running = sub { $show->( map { s/$mark/"/gr } @_ ) };
    }

    # Whether file names still arrive whole. Its other variables are not set yet.
    local $SIG{__WARN__} = sub { };
    $trial = 1;
    my $name = 'a "b';
    main::Run_subst( 'test %S', 0, '', $name );
    refuse('this version of latexmk is not supported')
      if !ref $trial || "@$trial" ne "test $name" || @$trial != 2;
    $trial = undef;
}

1;
`

const configuration = String.raw`# For "latexmk -norc -r <this file>". See UnitexLatexmk.pm beside it.
defined &UnitexLatexmk::attach or die "unitex: UnitexLatexmk.pm was not loaded\n";
UnitexLatexmk::attach();
# The lists of the package "glossaries": terms, acronyms, symbols and numbers.
sub unitex_glo { return UnitexLatexmk::glossary( $_[0], qw(glo gls glg) ) }
sub unitex_acn { return UnitexLatexmk::glossary( $_[0], qw(acn acr alg) ) }
sub unitex_slo { return UnitexLatexmk::glossary( $_[0], qw(slo sls slg) ) }
sub unitex_nlo { return UnitexLatexmk::glossary( $_[0], qw(nlo nls nlg) ) }
add_cus_dep( 'glo', 'gls', 0, 'unitex_glo' );
add_cus_dep( 'acn', 'acr', 0, 'unitex_acn' );
add_cus_dep( 'slo', 'sls', 0, 'unitex_slo' );
add_cus_dep( 'nlo', 'nls', 0, 'unitex_nlo' );
1;
`

/**
 * Lets a document write files only where "openout_any" allows it. The document
 * runs later and can replace every global, so only locals are used here.
 */
const luaSetup = String.raw`local error, pairs, type = error, pairs, type
local may_write = kpse.out_name_ok_silent_extended or kpse.out_name_ok

local function check(name)
  if type(name) == "string" and not may_write(name) then
    error("unitex: cannot write this file", 0)
  end
  return name
end

-- Keeps only what LaTeX needs of this library.
local getinfo = debug.getinfo
for name in pairs(debug) do
  if name ~= "traceback" then debug[name] = nil end
end
if getinfo then
  debug.getinfo = function(first, ...)
    if type(first) == "number" then first = first + 1 end
    local info = getinfo(first, ...)
    if info then info.func = nil end
    return info
  end
end

-- A document has no need to change the environment.
os.setenv = function() end

local tmpdir = os.tmpdir
os.tmpdir = function(name)
  if name == nil then return tmpdir() end
  return tmpdir(check(name))
end

local output = io.output
io.output = function(file)
  if file == nil then return output() end
  return output(check(file))
end

if gzip then
  local open = gzip.open
  gzip.open = function(name, mode)
    if mode ~= nil and mode ~= "r" and mode ~= "rb" then check(name) end
    return open(name, mode)
  end
end

if mplib then
  local new = mplib.new
  mplib.new = function(options)
    local copy = {}
    for key, value in pairs(options or {}) do copy[key] = value end
    local find = copy.find_file
    copy.find_file = function(name, mode, kind)
      if mode == "w" then return check(name) end
      if find then return find(name, mode, kind) end
      return name
    end
    return new(copy)
  end
end
`

/** Writes the files into `folder` and returns what a command needs of them. */
export async function writeLatexmkFiles(
  folder: string,
  shellEscape: boolean,
  options: { isMiktex?: boolean } = {}
) {
  await mkdir(folder, { recursive: true })
  const latexmkrc = join(folder, "latexmkrc")
  await writeFile(join(folder, "UnitexLatexmk.pm"), perlModule)
  await writeFile(latexmkrc, configuration)
  const lua = join(folder, "setup.lua")
  await writeFile(lua, luaSetup)
  return {
    latexmkrc,
    env: {
      PERL5LIB: folder,
      PERL5OPT: "-MUnitexLatexmk",
      UNITEX_LUA: lua,
      ...(shellEscape && { UNITEX_SHELL_ESCAPE: "1" }),
      ...(options.isMiktex && { UNITEX_MIKTEX: "1" }),
    },
  }
}
