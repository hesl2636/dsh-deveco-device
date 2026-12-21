# Public entry: no PowerShell parameter binding/abbreviations for the CLI's long options.
Set-StrictMode -Version 3
$ErrorActionPreference = 'Stop'
. (Join-Path $PSScriptRoot 'checkout.ps1')
. (Join-Path $PSScriptRoot 'manifest.ps1')

function Read-SourceArguments([string[]] $Tokens) {
    $usage = 'Usage: source-pull.bat source init --manifest-url URL [--manifest-branch BRANCH] [--manifest-name FILE] [--groups GROUPS] | source-pull.bat source sync [--jobs N]'
    if ($Tokens.Count -lt 2 -or $Tokens[0] -cne 'source' -or $Tokens[1] -cnotin @('init', 'sync')) { throw $usage }
    $action = $Tokens[1]
    $allowed = if ($action -eq 'init') { @('--manifest-url', '--manifest-branch', '--manifest-name', '--groups') } else { @('--jobs') }
    $options = @{}
    for ($i = 2; $i -lt $Tokens.Count; $i += 2) {
        $flag = $Tokens[$i]
        if ($flag -cnotin $allowed) { throw "Unsupported option for source ${action}: '$flag'. $usage" }
        if ($options.ContainsKey($flag)) { throw "Duplicate option '$flag'." }
        if ($i + 1 -eq $Tokens.Count -or -not $Tokens[$i + 1] -or $Tokens[$i + 1].StartsWith('--')) {
            throw "Missing value for '$flag'."
        }
        $options[$flag] = $Tokens[$i + 1]
    }
    if ($action -eq 'init') {
        if (-not $options.ContainsKey('--manifest-url')) { throw "The --manifest-url option is required. $usage" }
        $url = $options['--manifest-url']
        $branch = if ($options.ContainsKey('--manifest-branch')) { $options['--manifest-branch'] } else { 'master' }
        $name = if ($options.ContainsKey('--manifest-name')) { $options['--manifest-name'] } else { 'default.xml' }
        Assert-SourceUrl $url
        $null = Get-ManifestFetchRef $branch
        Assert-RelativePath $name
        $groups = ''
        if ($options.ContainsKey('--groups')) {
            $groupTokens = @($options['--groups'] -split '[,\s]+' | Where-Object { $_ })
            foreach ($group in $groupTokens) {
                if ($group -cnotmatch '\A[A-Za-z0-9_.:-]+\z') { throw "Invalid manifest group: '$group'" }
            }
            $groups = @($groupTokens | Select-Object -Unique) -join ','
        }
        return [pscustomobject]@{
            action = $action
            selection = [pscustomobject][ordered]@{ manifestUrl = $url; manifestBranch = $branch; manifestName = $name; manifestGroups = $groups }
        }
    }
    $jobs = [Math]::Min([Environment]::ProcessorCount, 8)
    if ($options.ContainsKey('--jobs')) {
        $value = $options['--jobs']
        if ($value -notmatch '\A[0-9]+\z' -or -not [int]::TryParse($value, [ref]$jobs) -or $jobs -lt 1) {
            throw 'The --jobs option must be a positive integer.'
        }
    }
    return [pscustomobject]@{ action = $action; jobs = $jobs }
}

function Get-CheckoutTarget {
    # This entry is launched in a fresh PowerShell process; Windows PowerShell's
    # provider can misresolve an inherited cwd with wildcard characters like brackets.
    $target = [IO.Path]::GetFullPath([Environment]::CurrentDirectory)
    if ($target -notmatch '^[A-Za-z]:\\.+' -or $target.Substring(2).Contains(':')) {
        throw 'Run source init or source sync in a directory on a local drive (not the drive root).'
    }
    for ($parent = $target; $parent; $parent = [IO.Path]::GetDirectoryName($parent)) {
        if ((Get-PathKind $parent) -ne 'directory') { throw "Workspace or parent is not a regular directory: '$parent'" }
    }
    return $target
}

function Initialize-SourceGit {
    $script:GitExe = (Get-Command git.exe -CommandType Application | Select-Object -First 1).Source
    $env:GIT_TERMINAL_PROMPT = '0'
    $env:GCM_INTERACTIVE = 'Never'
    foreach ($name in @('GIT_DIR', 'GIT_WORK_TREE', 'GIT_INDEX_FILE', 'GIT_COMMON_DIR', 'GIT_OBJECT_DIRECTORY',
        'GIT_ALTERNATE_OBJECT_DIRECTORIES', 'GIT_NAMESPACE', 'GIT_LITERAL_PATHSPECS', 'GIT_GLOB_PATHSPECS',
        'GIT_NOGLOB_PATHSPECS', 'GIT_ICASE_PATHSPECS')) {
        [Environment]::SetEnvironmentVariable($name, $null, 'Process')
    }
}

function Read-SourcePlan([string] $State) {
    $file = Join-Path $State 'plan.json'
    if ((Get-PathKind $file) -ne 'file') { throw 'No managed source plan; run source init in an empty workspace.' }
    $plan = Get-Content -LiteralPath $file -Raw -Encoding UTF8 | ConvertFrom-Json
    Assert-Plan $plan
    return $plan
}

function Write-SourceJson([string] $Path, $Data) {
    $json = $Data | ConvertTo-Json -Depth 12
    [IO.File]::WriteAllText($Path, $json, [Text.UTF8Encoding]::new($false))
}

function New-SourcePlan($Selection) {
    $tmp = Join-Path ([IO.Path]::GetTempPath()) ('deveco-manifest-' + [guid]::NewGuid().ToString('N'))
    $null = [IO.Directory]::CreateDirectory($tmp)
    try {
        [Console]::WriteLine("[manifest] $($Selection.manifestUrl) $($Selection.manifestBranch) $($Selection.manifestName)")
        $ref = Get-ManifestFetchRef $Selection.manifestBranch
        $commit = Initialize-Checkout $tmp $Selection.manifestUrl $ref 1
        $manifest = Read-SourceManifest $tmp $Selection
        $plan = [pscustomobject][ordered]@{
            schema = 1; selection = $Selection; manifestCommit = $commit
            defaultRevision = $manifest.defaultRevision; defaultBranch = $manifest.defaultBranch
            projects = @($manifest.projects | Sort-Object { $_.path.Split('/').Length }, path)
        }
        Assert-Plan $plan
        return $plan
    } finally { Remove-ScratchDirectory $tmp }
}

function Write-SourcePreview([string] $Path, $Plan) {
    $preview = [ordered]@{ version = 1; projectCount = $Plan.projects.Count }
    if ($Plan.defaultRevision) { $preview['defaultRevision'] = $Plan.defaultRevision }
    if ($Plan.defaultBranch) { $preview['defaultBranch'] = $Plan.defaultBranch }
    $preview['projects'] = @(
        foreach ($project in $Plan.projects) {
            $item = [ordered]@{ name = $project.name; path = $project.path; revision = $project.revision; remote = $project.remote }
            if ($project.branch) { $item['branch'] = $project.branch }
            [pscustomobject]$item
        }
    )
    Write-SourceJson $Path $preview
}

function Assert-EmptySourceTarget([string] $Target) {
    if ([IO.Directory]::GetFileSystemEntries($Target).Length -ne 0) {
        throw 'The workspace is not empty and has no managed source plan. Choose an empty directory.'
    }
}

function Invoke-SourceInit([string] $Target, $Selection) {
    $repo = Join-Path $Target '.repo'
    if ((Get-PathKind $repo) -ne 'missing') {
        $planPath = Get-ContainedPath $Target '.repo/deveco-source/plan.json'
        $plan = Read-SourcePlan ([IO.Path]::GetDirectoryName($planPath))
        foreach ($key in @('manifestUrl', 'manifestBranch', 'manifestName')) {
            if ($plan.selection.$key -cne $Selection.$key) {
                throw 'This workspace was initialized with a different manifest selection. Choose a different empty directory.'
            }
        }
        if ((Get-SelectionGroups $plan.selection) -cne (Get-SelectionGroups $Selection)) {
            throw 'This workspace was initialized with a different manifest selection. Choose a different empty directory.'
        }
        [Console]::WriteLine("Source workspace is already initialized ($($plan.projects.Count) projects).")
        return
    }

    Assert-EmptySourceTarget $Target
    Initialize-SourceGit
    $plan = New-SourcePlan $Selection
    # Fetch/parse outside of the target, then publish all metadata with one same-volume move.
    Assert-EmptySourceTarget $Target
    $stage = Join-Path $Target ('.deveco-source-init-' + [guid]::NewGuid().ToString('N'))
    $state = Join-Path $stage 'deveco-source'
    $null = [IO.Directory]::CreateDirectory($state)
    try {
        Write-SourceJson (Join-Path $state 'plan.json') $plan
        Write-SourcePreview (Join-Path $state 'preview.json') $plan
        if (@([IO.Directory]::GetFileSystemEntries($Target) | Where-Object { $_ -ne $stage }).Count -gt 0) {
            throw 'The workspace is no longer empty. Initialization was not applied.'
        }
        [IO.Directory]::Move($stage, $repo)
    } finally { Remove-ScratchDirectory $stage }
    [Console]::WriteLine("Initialized source workspace ($($plan.projects.Count) projects; no project code downloaded).")
}

function Sync-SourceProjects([string] $Target, [string] $State, $Plan, [int] $Jobs, [Collections.Generic.HashSet[string]] $Paths) {
    $children = [Collections.Generic.Dictionary[string,object]]::new([StringComparer]::OrdinalIgnoreCase)
    $ready = [Collections.Generic.Queue[object]]::new()
    foreach ($project in $Plan.projects) {
        $parent = Get-NearestPath $Paths $project.path
        $item = [pscustomobject]@{ project = $project; parent = $parent; blocked = $null }
        if ($parent) {
            if (-not $children.ContainsKey($parent)) { $children[$parent] = [Collections.Generic.List[object]]::new() }
            $children[$parent].Add($item)
        } else { $ready.Enqueue($item) }
    }
    $worker = {
        param($Helpers, $GitExe, $Target, $State, $Commit, $Project, $Parent)
        Set-StrictMode -Version 3
        $ErrorActionPreference = 'Stop'
        . $Helpers
        Sync-SourceProject $Target $State $Commit $Project $Parent
    }
    $helpers = Join-Path $PSScriptRoot 'checkout.ps1'
    $active = [Collections.Generic.List[object]]::new()
    $total = $Plan.projects.Count
    $limit = [Math]::Min($Jobs, $total)
    $counts = @{ fetched = 0; reused = 0; failed = 0; blocked = 0 }
    $pool = [RunspaceFactory]::CreateRunspacePool(1, $limit)
    try {
        $pool.Open()
        while ($ready.Count -gt 0 -or $active.Count -gt 0) {
            while ($ready.Count -gt 0 -and $active.Count -lt $limit) {
                $item = $ready.Dequeue()
                $path = $item.project.path
                if ($item.blocked) {
                    $counts.blocked++
                    [Console]::Error.WriteLine("[blocked] $path (ancestor '$($item.blocked)' failed)")
                    if ($children.ContainsKey($path)) {
                        foreach ($child in $children[$path]) { $child.blocked = $item.blocked; $ready.Enqueue($child) }
                    }
                    continue
                }
                $ps = [PowerShell]::Create()
                try {
                    $ps.RunspacePool = $pool
                    $null = $ps.AddScript($worker.ToString()).AddArgument($helpers).AddArgument($GitExe).AddArgument($Target).
                        AddArgument($State).AddArgument($Plan.manifestCommit).AddArgument($item.project).AddArgument($item.parent)
                    $handle = $ps.BeginInvoke()
                    $active.Add([pscustomobject]@{ path = $path; shell = $ps; handle = $handle })
                } catch { $ps.Dispose(); throw }
            }
            $settled = $false
            for ($i = $active.Count - 1; $i -ge 0; $i--) {
                $job = $active[$i]
                if (-not $job.handle.IsCompleted) { continue }
                $settled = $true
                $path = $job.path
                $failed = $false
                try {
                    $result = $job.shell.EndInvoke($job.handle)
                    if ($result.Count -ne 1 -or $result[0].ToString() -notin @('fetched', 'reused')) {
                        throw 'Checkout worker produced no valid result.'
                    }
                    $status = $result[0].ToString()
                    $counts[$status]++
                    $done = $counts.fetched + $counts.reused
                    [Console]::WriteLine("deveco-source-progress $done/$total $path")
                } catch {
                    $counts.failed++
                    $failed = $true
                    [Console]::Error.WriteLine("[checkout] ${path}: $($_.Exception.Message)")
                } finally {
                    $job.shell.Dispose()
                    $active.RemoveAt($i)
                }
                if ($children.ContainsKey($path)) {
                    foreach ($child in $children[$path]) {
                        if ($failed) { $child.blocked = $path }
                        $ready.Enqueue($child)
                    }
                }
            }
            if (-not $settled -and $active.Count -gt 0) { Start-Sleep -Milliseconds 40 }
        }
    } finally {
        foreach ($job in $active) { $job.shell.Dispose() }
        $pool.Dispose()
    }
    return $counts
}

function Invoke-SourceSync([string] $Target, [int] $Jobs) {
    $state = Get-ContainedPath $Target '.repo/deveco-source'
    if ((Get-PathKind $state) -ne 'directory') { throw 'No managed source workspace; run source init first.' }
    $lockPath = Join-Path $state 'sync.lock'
    if ((Get-PathKind $lockPath) -notin @('missing', 'file')) { throw "Invalid source lock path: '$lockPath'" }
    try { $lock = [IO.File]::Open($lockPath, 'OpenOrCreate', 'ReadWrite', 'None') }
    catch [IO.IOException] { throw "Could not lock '$Target'; check whether another source sync is running. $($_.Exception.Message)" }
    try {
        # Only our own staging names, after taking the exclusive workspace lock.
        # This also repairs checkout directories left by the pre-Node implementation.
        $stale = Get-ChildItem -LiteralPath $state -Directory -Force | Where-Object {
            $_.Name -match '^(?:checkout|c)-[0-9a-f]{32}$'
        }
        foreach ($directory in $stale) {
            try { Remove-ScratchDirectory $directory.FullName }
            catch {
                # An editor can retain a handle to an abandoned .git directory. A unique new
                # staging path is still safe; retry this cleanup on every subsequent sync.
                [Console]::Error.WriteLine("Warning: could not clean abandoned staging '$($directory.FullName)': $($_.Exception.Message)")
            }
        }
        # Never leave success evidence for a sync that is now running or that failed.
        $complete = Join-Path $state 'complete.json'
        switch (Get-PathKind $complete) {
            'file' { [IO.File]::Delete($complete) }
            'missing' { }
            default { throw "Invalid source completion marker path: '$complete'" }
        }
        $plan = Read-SourcePlan $state
        Initialize-SourceGit
        $paths = [Collections.Generic.HashSet[string]]::new([StringComparer]::OrdinalIgnoreCase)
        foreach ($project in $plan.projects) { $null = $paths.Add($project.path) }
        [Console]::WriteLine("Syncing $($plan.projects.Count) projects with --jobs $Jobs.")
        $counts = Sync-SourceProjects $Target $state $plan $Jobs $paths
        if ($counts.failed -or $counts.blocked) {
            throw "Sync incomplete: $($counts.fetched) fetched, $($counts.reused) reused, $($counts.failed) failed, $($counts.blocked) blocked."
        }
        Repair-WorkspaceSymlinks $Target $state
        $failedEntries = 0
        foreach ($project in $plan.projects) {
            foreach ($entry in $project.entries) {
                try {
                    Publish-SourceEntry $Target $state $project $entry (Get-NearestPath $paths $entry.dest)
                } catch {
                    $failedEntries++
                    [Console]::Error.WriteLine("[entries] $($entry.dest): $($_.Exception.Message)")
                }
            }
        }
        if ($failedEntries) { throw "Sync incomplete: $failedEntries manifest entries failed to publish." }
        $tmp = Join-Path $state ('complete-' + [guid]::NewGuid().ToString('N') + '.json')
        try {
            Write-SourceJson $tmp ([ordered]@{
                version = 1; manifestUrl = $plan.selection.manifestUrl; manifestBranch = $plan.selection.manifestBranch
                manifestName = $plan.selection.manifestName; projectCount = $plan.projects.Count
                projects = @($plan.projects | ForEach-Object { $_.path })
            })
            [IO.File]::Move($tmp, $complete)
        } finally { [IO.File]::Delete($tmp) }
        [Console]::WriteLine("Source sync complete: $($counts.fetched) fetched, $($counts.reused) reused.")
    } finally { $lock.Dispose() }
}

[Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)
try { $request = Read-SourceArguments $args }
catch { [Console]::Error.WriteLine("[arguments] $($_.Exception.Message)"); exit 2 }
try {
    $target = Get-CheckoutTarget
    if ($request.action -eq 'init') { Invoke-SourceInit $target $request.selection }
    else { Invoke-SourceSync $target $request.jobs }
    exit 0
} catch {
    [Console]::Error.WriteLine("[source $($request.action)] $($_.Exception.Message)")
    if ($request.action -eq 'sync') {
        [Console]::Error.WriteLine("Retry from the same workspace: deveco-device-cli source sync --jobs $($request.jobs)")
    }
    exit 1
}
