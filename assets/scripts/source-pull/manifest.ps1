# Manifest subset for the Windows source backend. Without --groups every project
# syncs (groups are metadata). With --groups the selection is repo-style: a project
# is kept only when one of its groups is selected, so "default" (implicit for
# projects without a groups attribute, and listed on the OpenHarmony platform
# repositories) has to be requested explicitly to be synced.
function Assert-RelativePath([string] $Relative) {
    foreach ($part in $Relative.Split('/')) {
        if (-not $part -or $part -match '[\x00-\x1f<>:"\\|?*~]|[. ]\z' -or
            $part -in @('.git', '.repo', '.deveco-source-pull') -or
            $part -match '^(CON|PRN|AUX|NUL|CONIN\$|CONOUT\$|COM[0-9\u00b9\u00b2\u00b3]|LPT[0-9\u00b9\u00b2\u00b3]) *(?:\.|$)') {
            throw "Invalid manifest path: '$Relative'"
        }
    }
}

function Assert-SourceUrl([string] $Url) {
    if ($Url -cmatch '^[A-Za-z0-9_.-]+@[A-Za-z0-9][A-Za-z0-9.-]*:([A-Za-z0-9_./+@-]+)$') {
        Assert-RelativePath $Matches[1].TrimStart('/').TrimEnd('/')
        return
    }
    $uri = $null
    if ($Url -notmatch '^(https://|ssh://|file:///)' -or
        -not [Uri]::TryCreate($Url, [UriKind]::Absolute, [ref]$uri) -or
        $uri.Query -or $uri.Fragment -or $Url -match '[\s\p{Cc}\\"]' -or
        ($uri.IsFile -and ($uri.IsUnc -or $uri.LocalPath -notmatch '^[A-Za-z]:\\')) -or
        ($uri.Scheme -eq 'https' -and $uri.UserInfo) -or
        ($uri.Scheme -eq 'ssh' -and ($uri.UserInfo -and $uri.UserInfo -notmatch '^[A-Za-z0-9_.-]+$'))) {
        throw "Expected an HTTPS, SSH or local file:/// Git URL: '$Url'"
    }
}

function Resolve-FetchBase([string] $ManifestUrl, [string] $Fetch) {
    if (-not $Fetch -or $Fetch -match '[\s\p{Cc}\\"?#]' -or $Fetch.StartsWith('//')) {
        throw "Unsupported manifest remote fetch URL: '$Fetch'"
    }
    if ($Fetch -notmatch '^[^/]+:') {
        # Relative remotes (notably fetch=".") are based on the manifest repository URL.
        if ($ManifestUrl -cmatch '\A([A-Za-z0-9_.-]+@[A-Za-z0-9][A-Za-z0-9.-]*):(.+)\z') {
            $hostPrefix = $Matches[1] + ':'
            $manifestPath = $Matches[2]
            $baseUri = [Uri]('ssh://relative.invalid/' + $manifestPath.TrimStart('/'))
            $path = ([Uri]::new($baseUri, $Fetch)).AbsolutePath
            if (-not $manifestPath.StartsWith('/') -and -not $Fetch.StartsWith('/')) { $path = $path.TrimStart('/') }
            $Fetch = $hostPrefix + $path
        } else {
            $Fetch = ([Uri]::new([Uri]$ManifestUrl, $Fetch)).AbsoluteUri
        }
    }
    Assert-SourceUrl $Fetch
    return $Fetch.TrimEnd('/')
}

function Get-FetchRef([string] $Revision) {
    if ($Revision -match '\A(?:[a-f0-9]{40}|[a-f0-9]{64})\z') { return $Revision }
    if (-not $Revision -or $Revision -eq '@' -or $Revision.Contains('..') -or $Revision.Contains('@{') -or
        $Revision -match '[\x00-\x20\x7f"~^:?*\[\\]|(?:^|/)[.-]|(?:\.lock)(?:/|\z)|//|[/.]\z') {
        throw "Unsupported revision: '$Revision'"
    }
    if ($Revision -cmatch '\Arefs/(heads|tags)/.') { return $Revision }
    if ($Revision.StartsWith('refs/', [StringComparison]::Ordinal)) { throw "Unsupported revision: '$Revision'" }
    return "refs/heads/$Revision"
}

function Get-ManifestFetchRef([string] $Branch) {
    $ref = Get-FetchRef $Branch
    if (-not $ref.StartsWith('refs/heads/', [StringComparison]::Ordinal)) {
        throw "Expected a manifest branch name: '$Branch'"
    }
    return $ref
}

function Get-DestinationBranch([string] $Explicit, [string] $Revision) {
    $ref = if ($Explicit) { Get-ManifestFetchRef $Explicit } elseif ($Revision) { Get-FetchRef $Revision }
    if ($ref -and $ref.StartsWith('refs/heads/', [StringComparison]::Ordinal)) {
        return $ref.Substring('refs/heads/'.Length)
    }
}

function Assert-Attributes([System.Xml.XmlElement] $Node, [string[]] $Allowed) {
    foreach ($attr in $Node.Attributes) {
        if ($attr.Name -cnotin $Allowed) { throw "Unsupported attribute '$($attr.Name)' on <$($Node.PSBase.Name)>" }
    }
}

function Merge-GroupLists([string] $Left, [string] $Right) {
    $groups = @($Left -split '[,\s]+' | Where-Object { $_ }) + @($Right -split '[,\s]+' | Where-Object { $_ })
    return (@($groups | Select-Object -Unique)) -join ','
}

function Get-SelectionGroups($Selection) {
    # Plans written before --groups existed have no manifestGroups field, and
    # StrictMode rejects reading a property that does not exist.
    $property = $Selection.PSObject.Properties['manifestGroups']
    if ($property -and $property.Value) { return [string] $property.Value }
    return ''
}

function Read-ManifestNodes([string] $Root, [string] $File, [string[]] $Stack = @(), [string] $InheritedGroups = '') {
    Assert-RelativePath $File
    if ($File -in $Stack -or $Stack.Count -ge 32) { throw "Manifest include cycle or depth limit: '$File'" }
    $path = Get-ContainedPath $Root $File
    if ((Get-PathKind $path) -ne 'file') { throw "Manifest file not found: '$File'" }
    $settings = New-Object System.Xml.XmlReaderSettings
    $settings.DtdProcessing = [System.Xml.DtdProcessing]::Prohibit
    $settings.XmlResolver = $null
    $settings.MaxCharactersInDocument = 8MB
    $reader = [System.Xml.XmlReader]::Create($path, $settings)
    $doc = New-Object System.Xml.XmlDocument
    $doc.XmlResolver = $null
    try { $doc.Load($reader) } finally { $reader.Dispose() }
    if ($null -eq $doc.DocumentElement -or $doc.DocumentElement.PSBase.Name -cne 'manifest') {
        throw "Invalid manifest root: '$File'"
    }
    Assert-Attributes $doc.DocumentElement @()
    foreach ($node in $doc.DocumentElement.ChildNodes) {
        if ($node.NodeType -ne [System.Xml.XmlNodeType]::Element) { continue }
        if ($node.PSBase.Name -ceq 'include') {
            Assert-Attributes $node @('name', 'groups')
            $includeGroups = Merge-GroupLists $InheritedGroups $node.GetAttribute('groups')
            Read-ManifestNodes $Root $node.GetAttribute('name') ($Stack + $File) $includeGroups
        } else {
            if ($InheritedGroups -and $node.PSBase.Name -ceq 'project') {
                $node.SetAttribute('groups', (Merge-GroupLists $InheritedGroups $node.GetAttribute('groups')))
            }
            $node
        }
    }
}

function Read-SourceManifest([string] $Root, $Selection) {
    $nodes = @(Read-ManifestNodes $Root $Selection.manifestName)
    $groups = Get-SelectionGroups $Selection
    $selectedGroups = $null
    if ($groups) {
        $selectedGroups = [Collections.Generic.HashSet[string]]::new([StringComparer]::Ordinal)
        foreach ($group in $groups.Split(',')) { $null = $selectedGroups.Add($group) }
    }
    $remotes = [Collections.Generic.Dictionary[string,object]]::new([StringComparer]::Ordinal)
    $defaultRemote = ''
    $defaultRevision = ''
    $defaultDestBranch = ''
    $hasDefault = $false
    foreach ($node in $nodes) {
        switch -CaseSensitive ($node.PSBase.Name) {
            'remote' {
                Assert-Attributes $node @('name', 'fetch', 'revision', 'review', 'alias', 'pushurl')
                $name = $node.GetAttribute('name')
                $url = Resolve-FetchBase $Selection.manifestUrl $node.GetAttribute('fetch')
                $revision = $node.GetAttribute('revision')
                if (-not $name) { throw 'Missing remote name' }
                if ($remotes.ContainsKey($name) -and
                    ($remotes[$name].url -cne $url -or $remotes[$name].revision -cne $revision)) {
                    throw "Conflicting manifest remote: '$name'"
                }
                $remotes[$name] = @{ url = $url; revision = $revision }
            }
            'default' {
                Assert-Attributes $node @('remote', 'revision', 'sync-j', 'sync-c', 'dest-branch', 'upstream')
                $remote = $node.GetAttribute('remote')
                $revision = $node.GetAttribute('revision')
                $destBranch = $node.GetAttribute('dest-branch')
                if ($hasDefault -and ($defaultRemote -cne $remote -or $defaultRevision -cne $revision -or $defaultDestBranch -cne $destBranch)) {
                    throw 'Conflicting manifest defaults'
                }
                $hasDefault = $true
                $defaultRemote = $remote
                $defaultRevision = $revision
                $defaultDestBranch = $destBranch
            }
            'project' { }
            default { throw "Unsupported manifest element <$($node.PSBase.Name)>" }
        }
    }

    $projects = @(
        foreach ($node in $nodes) {
            if ($node.PSBase.Name -cne 'project') { continue }
            Assert-Attributes $node @('name', 'path', 'remote', 'revision', 'groups', 'clone-depth', 'sync-c', 'dest-branch', 'upstream')
            $projectGroups = @($node.GetAttribute('groups') -split '[,\s]+' | Where-Object { $_ })
            if (-not $projectGroups.Count) { $projectGroups = @('default') }
            if ($selectedGroups) {
                $included = $false
                foreach ($group in $projectGroups) {
                    if ($selectedGroups.Contains($group)) { $included = $true; break }
                }
                if (-not $included) { continue }
            }
            $name = $node.GetAttribute('name')
            $path = $node.GetAttribute('path')
            if (-not $path) { $path = $name }
            Assert-RelativePath $name
            Assert-RelativePath $path
            $remoteName = $node.GetAttribute('remote')
            if (-not $remoteName) { $remoteName = $defaultRemote }
            if (-not $remotes.ContainsKey($remoteName)) { throw "Unknown remote '$remoteName' for '$path'" }
            $remote = $remotes[$remoteName]
            $revision = $node.GetAttribute('revision')
            if (-not $revision) { $revision = $remote.revision }
            if (-not $revision) { $revision = $defaultRevision }
            $destBranch = $node.GetAttribute('dest-branch')
            if (-not $destBranch) { $destBranch = $defaultDestBranch }
            $depth = 1
            if ($node.HasAttribute('clone-depth')) {
                if (-not [int]::TryParse($node.GetAttribute('clone-depth'), [ref]$depth) -or $depth -lt 1) {
                    throw "Invalid clone-depth for '$path'"
                }
            }
            $entries = @(
                foreach ($child in $node.ChildNodes) {
                    if ($child.NodeType -ne [System.Xml.XmlNodeType]::Element) { continue }
                    $type = $child.PSBase.Name
                    if ($type -cnotin @('linkfile', 'copyfile')) { throw "Unsupported project element <$type> at '$path'" }
                    Assert-Attributes $child @('src', 'dest')
                    [pscustomobject]@{ type = $type; src = $child.GetAttribute('src'); dest = $child.GetAttribute('dest') }
                }
            )
            $repoName = $name
            if (-not $repoName.EndsWith('.git', [StringComparison]::Ordinal)) { $repoName += '.git' }
            $url = $remote.url + '/' + (($repoName.Split('/') | ForEach-Object { [Uri]::EscapeDataString($_) }) -join '/')
            # SCP-style URLs use literal path bytes, not URL percent escapes.
            if ($remote.url -cmatch '^[^/]+@[^/]+:') { $url = $remote.url + '/' + $repoName }
            [pscustomobject]@{
                name = $name; path = $path; remote = $remoteName; revision = $revision
                branch = (Get-DestinationBranch $destBranch $revision)
                url = $url; ref = (Get-FetchRef $revision); depth = $depth; entries = $entries
            }
        }
    )
    if ($defaultRevision) { $null = Get-FetchRef $defaultRevision }
    return [pscustomobject]@{
        defaultRevision = $defaultRevision
        defaultBranch = (Get-DestinationBranch $defaultDestBranch $defaultRevision)
        projects = $projects
    }
}

function Assert-Plan($Plan) {
    if ($null -eq $Plan -or $Plan.schema -ne 1 -or $Plan.manifestCommit -notmatch '\A(?:[a-f0-9]{40}|[a-f0-9]{64})\z') {
        throw 'Unsupported or invalid saved source plan.'
    }
    Assert-SourceUrl $Plan.selection.manifestUrl
    $null = Get-ManifestFetchRef $Plan.selection.manifestBranch
    Assert-RelativePath $Plan.selection.manifestName
    $groups = Get-SelectionGroups $Plan.selection
    if ($groups -and $groups -cnotmatch '\A[A-Za-z0-9_.:-]+(?:,[A-Za-z0-9_.:-]+)*\z') {
        throw 'Invalid manifest groups in saved source plan.'
    }
    if ($Plan.defaultRevision) { $null = Get-FetchRef $Plan.defaultRevision }
    if (-not $Plan.projects -or $Plan.projects.Count -eq 0) { throw 'The manifest contains no projects.' }
    $paths = [Collections.Generic.HashSet[string]]::new([StringComparer]::OrdinalIgnoreCase)
    $destinations = [Collections.Generic.HashSet[string]]::new([StringComparer]::OrdinalIgnoreCase)
    foreach ($project in $Plan.projects) {
        Assert-RelativePath $project.name
        Assert-RelativePath $project.path
        Assert-SourceUrl $project.url
        if ((Get-FetchRef $project.revision) -cne $project.ref -or $project.depth -isnot [int] -or $project.depth -lt 1) {
            throw "Invalid project ref or depth: '$($project.path)'"
        }
        if (-not $paths.Add($project.path)) { throw "Duplicate checkout path: '$($project.path)'" }
        foreach ($entry in $project.entries) {
            if ($entry.type -cnotin @('linkfile', 'copyfile')) { throw "Unsupported source entry: '$($entry.type)'" }
            if ($entry.src -ne '.' -or $entry.type -ne 'linkfile') { Assert-RelativePath $entry.src }
            Assert-RelativePath $entry.dest
            if (-not $destinations.Add($entry.dest)) { throw "Duplicate entry destination: '$($entry.dest)'" }
        }
    }
    foreach ($dest in $destinations) {
        if ($paths.Contains($dest)) { throw "Entry destination overlaps a checkout: '$dest'" }
    }
    foreach ($path in $paths) {
        if (Get-NearestPath $destinations $path) { throw "Entry destination is an ancestor of checkout '$path'" }
    }
    foreach ($dest in $destinations) {
        if (Get-NearestPath $destinations $dest) { throw "Overlapping entry destinations at '$dest'" }
    }
}
