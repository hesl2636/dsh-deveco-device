# Filesystem and Git helpers shared by the main script and checkout workers.
$script:SourceNodeExe = $null
$script:SourceFileSystem = Join-Path $PSScriptRoot 'filesystem.cjs'

function Get-SourceNodeExe {
    if ($script:SourceNodeExe) { return $script:SourceNodeExe }
    $command = Get-Command node.exe -CommandType Application -ErrorAction SilentlyContinue |
        Select-Object -First 1
    if (-not $command -or -not [IO.File]::Exists($command.Source)) {
        throw 'Node.js 22 or newer is required for Windows long paths; add node.exe to the current process PATH.'
    }
    $script:SourceNodeExe = $command.Source
    $version = (& $script:SourceNodeExe --version 2>&1 | Out-String).Trim()
    $parsedVersion = $null
    if ($LASTEXITCODE -ne 0 -or -not [version]::TryParse($version.TrimStart('v'), [ref]$parsedVersion) -or
        $parsedVersion.Major -lt 22) {
        throw "Node.js 22 or newer is required for Windows long paths; found '$version'."
    }
    return $script:SourceNodeExe
}

function Invoke-SourceFileSystem([string] $Operation, [string[]] $Paths) {
    if (-not [IO.File]::Exists($script:SourceFileSystem)) {
        throw "Source scripts are incomplete; missing '$script:SourceFileSystem'."
    }
    $node = Get-SourceNodeExe
    $output = @(& $node $script:SourceFileSystem $Operation @Paths 2>&1)
    if ($LASTEXITCODE -ne 0) {
        $details = ($output | ForEach-Object { $_.ToString() }) -join [Environment]::NewLine
        throw "Filesystem $Operation failed: $details"
    }
    return @($output | ForEach-Object { $_.ToString() })
}

function Get-PathKind([string] $Path) {
    try { $attrs = [IO.File]::GetAttributes($Path) }
    catch [IO.FileNotFoundException], [IO.DirectoryNotFoundException] {
        if ($Path.Length -lt 240) { return 'missing' }
        return Invoke-SourceFileSystem 'kind' @($Path) | Select-Object -First 1
    }
    catch [IO.PathTooLongException] {
        return Invoke-SourceFileSystem 'kind' @($Path) | Select-Object -First 1
    }
    if ($attrs -band [IO.FileAttributes]::ReparsePoint) { return 'link' }
    if ($attrs -band [IO.FileAttributes]::Directory) { return 'directory' }
    return 'file'
}

function Get-ContainedPath([string] $Root, [string] $Relative, [switch] $CreateParents) {
    if ((Get-PathKind $Root) -ne 'directory') { throw "Not a regular directory: '$Root'" }
    $path = $Root
    $parts = $Relative.Split('/')
    for ($i = 0; $i -lt $parts.Length; $i++) {
        $path = [IO.Path]::Combine($path, $parts[$i])
        if ($i -eq $parts.Length - 1) { break }
        $kind = Get-PathKind $path
        if ($kind -eq 'missing' -and $CreateParents) {
            $null = [IO.Directory]::CreateDirectory($path)
            $kind = Get-PathKind $path
        }
        if ($kind -notin @('directory', 'missing')) { throw "Parent is not a regular directory: '$path'" }
    }
    return $path
}

function Get-NearestPath([Collections.Generic.HashSet[string]] $Paths, [string] $Relative) {
    $path = $Relative
    while (($cut = $path.LastIndexOf('/')) -ge 0) {
        $path = $path.Substring(0, $cut)
        if ($Paths.Contains($path)) { return $path }
    }
}

function Invoke-SourceGit([string[]] $GitArgs) {
    # PS 5.1 turns redirected native stderr into ErrorRecords. Test the process exit code.
    # These config overrides apply only to this invocation, never to the user's Git config.
    $ErrorActionPreference = 'Continue'
    $lines = @(& $GitExe -c core.longpaths=true -c core.autocrlf=false -c core.symlinks=false -c core.hooksPath=NUL `
        -c core.fsmonitor=false -c core.protectNTFS=true -c core.quotePath=false `
        -c protocol.allow=never -c protocol.https.allow=always -c protocol.ssh.allow=always -c protocol.file.allow=always @GitArgs 2>&1)
    $code = $LASTEXITCODE
    if ($code -ne 0) {
        $detail = ($lines | ForEach-Object { $_.ToString() }) -join [Environment]::NewLine
        throw "Git exited $code ($($GitArgs -join ' '))`n$detail"
    }
    foreach ($line in $lines) {
        if ($line -is [System.Management.Automation.ErrorRecord]) { [Console]::Error.WriteLine($line.ToString()) }
        else { $line }
    }
}

function Initialize-Checkout([string] $Path, [string] $Url, [string] $Ref, [int] $CloneDepth) {
    # Do not expose a .git directory while VS Code can discover the staging tree.
    # Its Git extension otherwise keeps the directory open and Windows cannot move it.
    $gitDir = Join-Path $Path '.deveco-git'
    $null = Invoke-SourceGit @('init', '--quiet', '--bare', '--template=', '--', $gitDir)
    $null = Invoke-SourceGit @("--git-dir=$gitDir", 'config', 'core.bare', 'false')
    $null = Invoke-SourceGit @("--git-dir=$gitDir", 'remote', 'add', '--', 'origin', $Url)
    $null = Invoke-SourceGit @("--git-dir=$gitDir", 'fetch', '--quiet', '--no-tags', '--no-recurse-submodules', '--depth', [string]$CloneDepth, '--', 'origin', $Ref)
    $commit = Invoke-SourceGit @("--git-dir=$gitDir", 'rev-parse', '--verify', 'FETCH_HEAD^{commit}')
    $null = Invoke-SourceGit @("--git-dir=$gitDir", "--work-tree=$Path", 'checkout', '--quiet', '--detach', $commit)
    $null = Invoke-SourceFileSystem 'materialize-symlinks' @($GitExe, $gitDir, $Path, $commit)
    return $commit
}

function Remove-ScratchDirectory([string] $Path, [switch] $BestEffort) {
    try {
        if ((Get-PathKind $Path) -in @('directory', 'link')) {
            Invoke-SourceFileSystem 'remove' @($Path) | Out-Null
        }
    } catch {
        if ($BestEffort) {
            # Preserve a fetch/checkout/move error; the next locked sync retries cleanup.
            [Console]::Error.WriteLine("Could not clean temporary directory '$Path': $($_.Exception.Message)")
        } else { throw "Could not clean temporary directory '$Path': $($_.Exception.Message)" }
    }
}

function Assert-ManagedCheckout([string] $Path, $Project, [string] $ManifestCommit) {
    $gitDir = Join-Path $Path '.git'
    if ((Get-PathKind $Path) -ne 'directory' -or (Get-PathKind $gitDir) -ne 'directory' -or
        (Get-PathKind (Join-Path $gitDir 'config')) -ne 'file' -or
        (Get-PathKind (Join-Path $gitDir 'HEAD')) -ne 'file') {
        throw "Existing path is not a managed checkout: '$Path'"
    }
    $config = @{}
    try {
        $lines = Invoke-SourceGit @('-C', $Path, 'config', '--local', '--get-regexp', '^(remote\.origin\.url|deveco\.(pullref|pullcommit|pullpath|manifestcommit))$')
        foreach ($line in $lines) {
            $key, $value = $line -split ' ', 2
            if ($config.ContainsKey($key)) { throw "Duplicate Git config '$key'" }
            $config[$key] = $value
        }
    } catch { throw "Existing path is not a managed checkout: '$Path'. $($_.Exception.Message)" }
    if ($config['remote.origin.url'] -cne $Project.url -or $config['deveco.pullref'] -cne $Project.ref -or
        $config['deveco.pullpath'] -cne $Project.path -or $config['deveco.manifestcommit'] -cne $ManifestCommit -or
        $config['deveco.pullcommit'] -notmatch '\A(?:[a-f0-9]{40}|[a-f0-9]{64})\z') {
        throw "Existing checkout does not match the saved source plan: '$Path'"
    }
    $actual = @(Invoke-SourceGit @('-C', $Path, 'rev-parse', '--show-toplevel', '--verify', 'HEAD'))
    if ($actual.Count -ne 2 -or [IO.Path]::GetFullPath($actual[0]) -ne $Path -or $actual[1] -cne $config['deveco.pullcommit']) {
        throw "Existing checkout worktree or HEAD differs from the saved sync: '$Path'. Local changes were not reset."
    }
    # Repair only untouched core.symlinks=false placeholders; the Node helper skips
    # missing or edited paths, so rerunning sync does not discard local changes.
    $null = Invoke-SourceFileSystem 'materialize-symlinks' @($GitExe, $gitDir, $Path, $config['deveco.pullcommit'])
}

function Repair-WorkspaceSymlinks([string] $Target, [string] $State) {
    # Repository-relative links that cross project boundaries resolve only once every
    # checkout sits at its final workspace path, so the per-checkout pass leaves those
    # placeholders untouched and this workspace-wide pass materializes them.
    $null = Invoke-SourceFileSystem 'materialize-workspace-symlinks' @($GitExe, $Target, $State)
}

function Assert-NoTrackedOverlap([string] $Owner, [string] $Relative) {
    # Include paths removed from the worktree or index but still tracked in HEAD. Query the
    # prefixes too, so a locally deleted tracked file cannot be replaced with a directory.
    $specs = [Collections.Generic.List[string]]::new()
    $prefix = $Relative
    while ($prefix) {
        $specs.Add(":(icase,literal)$prefix")
        $cut = $prefix.LastIndexOf('/')
        if ($cut -lt 0) { break }
        $prefix = $prefix.Substring(0, $cut)
    }
    foreach ($file in (Invoke-SourceGit (@('-C', $Owner, 'ls-files', '--cached', '--with-tree=HEAD', '--') + $specs.ToArray()))) {
        if ($file -eq $Relative -or $file.StartsWith("$Relative/", [StringComparison]::OrdinalIgnoreCase) -or
            $Relative.StartsWith("$file/", [StringComparison]::OrdinalIgnoreCase)) {
            throw "Refusing to use '$Relative' inside '$Owner': '$file' is tracked by the containing checkout."
        }
    }
}

function Sync-SourceProject([string] $Target, [string] $State, [string] $ManifestCommit, $Project, [string] $Parent) {
    $path = Get-ContainedPath $Target $Project.path
    $isExisting = (Get-PathKind $path) -ne 'missing'
    if ($isExisting) { Assert-ManagedCheckout $path $Project $ManifestCommit }
    if ($Parent) {
        $owner = Get-ContainedPath $Target $Parent
        Assert-NoTrackedOverlap $owner $Project.path.Substring($Parent.Length + 1)
    }
    # Preserve dirty worktrees and any branch movement upstream. Never fetch/reset an
    # existing managed project, even in a partially successful workspace.
    if ($isExisting) { return 'reused' }

    # Keep the staging prefix short, but rely on Node rather than legacy .NET
    # path handling for the actual deep tree and transient Windows file locks.
    $scratch = Join-Path $State ('c-' + [guid]::NewGuid().ToString('N'))
    $gitDir = Join-Path $scratch '.deveco-git'
    $published = $false
    $null = [IO.Directory]::CreateDirectory($scratch)
    try {
        $commit = Initialize-Checkout $scratch $Project.url $Project.ref $Project.depth
        $null = Invoke-SourceGit @("--git-dir=$gitDir", 'config', '--local', 'deveco.pullref', $Project.ref)
        $null = Invoke-SourceGit @("--git-dir=$gitDir", 'config', '--local', 'deveco.pullcommit', $commit)
        $null = Invoke-SourceGit @("--git-dir=$gitDir", 'config', '--local', 'deveco.pullpath', $Project.path)
        $null = Invoke-SourceGit @("--git-dir=$gitDir", 'config', '--local', 'deveco.manifestcommit', $ManifestCommit)
        # Recheck containment after fetching; rename will fail if the leaf already exists.
        $path = Get-ContainedPath $Target $Project.path -CreateParents
        Invoke-SourceFileSystem 'move' @($scratch, $path) | Out-Null
        $published = $true
        # Publish as a normal, self-contained repository only after the worktree move.
        Invoke-SourceFileSystem 'move' @((Join-Path $path '.deveco-git'), (Join-Path $path '.git')) | Out-Null
        $actual = Invoke-SourceGit @('-C', $path, 'rev-parse', '--verify', 'HEAD')
        if ($actual -cne $commit) { throw "Published checkout HEAD differs from the fetched commit: '$path'" }
        $published = $false
        return 'fetched'
    } finally {
        Remove-ScratchDirectory $scratch -BestEffort
        # The target did not exist before this operation; never leave a half-published checkout.
        if ($published) { Remove-ScratchDirectory $path -BestEffort }
    }
}

function Publish-SourceEntry([string] $Target, [string] $State, $Project, $Entry, [string] $Parent) {
    $projectPath = Get-ContainedPath $Target $Project.path
    $source = if ($Entry.src -eq '.') { $projectPath } else { Get-ContainedPath $projectPath $Entry.src }
    $dest = Get-ContainedPath $Target $Entry.dest
    if ($Parent) {
        $owner = Get-ContainedPath $Target $Parent
        Assert-NoTrackedOverlap $owner $Entry.dest.Substring($Parent.Length + 1)
    }
    $srcKind = Get-PathKind $source
    $destKind = Get-PathKind $dest
    if ($srcKind -eq 'directory' -and $Entry.type -ceq 'linkfile') {
        if ($dest -eq $source -or $dest.StartsWith("$source\", [StringComparison]::OrdinalIgnoreCase) -or
            $source.StartsWith("$dest\", [StringComparison]::OrdinalIgnoreCase)) {
            throw "Directory link would create a path cycle: '$dest'"
        }
        if ($destKind -eq 'link') {
            $link = Get-Item -LiteralPath $dest -Force
            if ($link.LinkType -eq 'Junction' -and @($link.Target).Count -eq 1 -and $link.Target[0] -eq $source) { return }
        }
        if ($destKind -ne 'missing') { throw "Refusing to overwrite manifest entry: '$dest'" }
        $dest = Get-ContainedPath $Target $Entry.dest -CreateParents
        # Windows PowerShell resolves the junction target as a wildcard path.
        $null = New-Item -ItemType Junction -Path $dest -Target ([WildcardPattern]::Escape($source))
    } elseif ($srcKind -eq 'file') {
        if ($destKind -eq 'file' -and (Get-FileHash -LiteralPath $dest).Hash -eq (Get-FileHash -LiteralPath $source).Hash) { return }
        if ($destKind -ne 'missing') { throw "Refusing to overwrite manifest entry: '$dest'" }
        $tmp = Join-Path $State ('entry-' + [guid]::NewGuid().ToString('N'))
        try {
            [IO.File]::Copy($source, $tmp, $false)
            # Verify the exact bytes being published against HEAD, even when an index flag
            # would hide local edits from git diff. --path applies the source's Git attributes.
            try { $expected = Invoke-SourceGit @('-C', $projectPath, 'rev-parse', '--verify', "HEAD:$($Entry.src)") }
            catch { throw "Manifest entry source is not an unmodified tracked file: '$source'" }
            $actual = Invoke-SourceGit @('-C', $projectPath, 'hash-object', "--path=$($Entry.src)", '--', $tmp)
            if ($actual -cne $expected) { throw "Manifest entry source is not an unmodified tracked file: '$source'" }
            $dest = Get-ContainedPath $Target $Entry.dest -CreateParents
            [IO.File]::Move($tmp, $dest)
        } finally { [IO.File]::Delete($tmp) }
    } else {
        throw "Manifest entry source is missing or unsupported: '$source'"
    }
}
