# tests/Detect-FileEncoding.Tests.ps1
# Pester v5 tests for the PowerShell implementation.
#
# Run with:
#   Invoke-Pester -Path .\tests\ -Output Detailed

#Requires -Version 5.1

BeforeAll {
    $libPath = Join-Path $PSScriptRoot '..\lib'
    . (Join-Path $libPath 'Get-FileEncoding.ps1')
    . (Join-Path $libPath 'Export-Results.ps1')
}

# ---------------------------------------------------------------------------
# Get-FileEncoding tests
# ---------------------------------------------------------------------------

Describe 'Get-FileEncoding' {

    BeforeAll {
        $testDir = Join-Path $TestDrive 'files'
        New-Item -Path $testDir -ItemType Directory | Out-Null
    }

    It 'detects UTF-8 BOM' {
        $path = Join-Path $testDir 'utf8bom.txt'
        # Write UTF-8 BOM manually: EF BB BF
        $bytes = [byte[]]@(0xEF, 0xBB, 0xBF) + [System.Text.Encoding]::UTF8.GetBytes('Hello world')
        [System.IO.File]::WriteAllBytes($path, $bytes)

        $result = Get-FileEncoding -FilePath $path
        $result.Encoding   | Should -Be 'UTF-8-BOM'
        $result.Confidence | Should -Be 1.0
        $result.Error      | Should -BeNullOrEmpty
    }

    It 'detects UTF-16 LE BOM' {
        $path = Join-Path $testDir 'utf16le.txt'
        $bytes = [byte[]]@(0xFF, 0xFE) + [System.Text.Encoding]::Unicode.GetBytes('Hello')
        [System.IO.File]::WriteAllBytes($path, $bytes)

        $result = Get-FileEncoding -FilePath $path
        $result.Encoding   | Should -Be 'UTF-16-LE'
        $result.Confidence | Should -Be 1.0
    }

    It 'detects UTF-16 BE BOM' {
        $path = Join-Path $testDir 'utf16be.txt'
        $bytes = [byte[]]@(0xFE, 0xFF) + [System.Text.Encoding]::BigEndianUnicode.GetBytes('Hello')
        [System.IO.File]::WriteAllBytes($path, $bytes)

        $result = Get-FileEncoding -FilePath $path
        $result.Encoding   | Should -Be 'UTF-16-BE'
        $result.Confidence | Should -Be 1.0
    }

    It 'detects ASCII heuristically' {
        $path = Join-Path $testDir 'ascii.txt'
        [System.IO.File]::WriteAllText($path, 'Plain ASCII only, no special chars.')

        $result = Get-FileEncoding -FilePath $path
        $result.Encoding | Should -Be 'ASCII'
        $result.Error    | Should -BeNullOrEmpty
    }

    It 'detects <Name>' -TestCases @(
        @{ Name = 'UTF-16 LE without BOM'; CodePage = 1200;  Codes = @(72, 0xE9, 108, 108, 111, 32, 116, 101, 120, 116); Expected = 'UTF-16-LE' }
        @{ Name = 'UTF-16 BE without BOM'; CodePage = 1201;  Codes = @(72, 0xE9, 108, 108, 111, 32, 116, 101, 120, 116); Expected = 'UTF-16-BE' }
        @{ Name = 'ISO-8859-1';            CodePage = 28591; Codes = @(108, 101, 32, 99, 97, 102, 0xE9, 32, 98, 111, 110); Expected = 'ISO-8859-1' }
    ) {
        param ($CodePage, $Codes, $Expected)
        $path = Join-Path $testDir 'legacy.txt'
        $text = -join ($Codes | ForEach-Object { [char]$_ })
        [System.IO.File]::WriteAllBytes($path, [System.Text.Encoding]::GetEncoding($CodePage).GetBytes($text))

        (Get-FileEncoding -FilePath $path).Encoding | Should -Be $Expected
    }

    It 'detects Windows-1252 from smart quotes' {
        $path = Join-Path $testDir 'cp1252.txt'
        [System.IO.File]::WriteAllBytes($path, [byte[]](@(0x93) + [byte[]][char[]]'quoted text' + @(0x94)))
        (Get-FileEncoding -FilePath $path).Encoding | Should -Be 'WINDOWS-1252'
    }

    It 'reports binary content as UNKNOWN' {
        $path = Join-Path $testDir 'binary.dat'
        [System.IO.File]::WriteAllBytes($path, [byte[]](0..255))
        (Get-FileEncoding -FilePath $path).Encoding | Should -Be 'UNKNOWN'
    }

    It 'detects UTF-8 when a character is split at the 64 KB limit' {
        $path = Join-Path $testDir 'split.txt'
        $bytes = [System.Text.Encoding]::UTF8.GetBytes(('a' * 65535) + [char]0xE9 + ' tail')
        [System.IO.File]::WriteAllBytes($path, $bytes)
        (Get-FileEncoding -FilePath $path).Encoding | Should -Be 'UTF-8'
    }

    It 'does not accept a cut-off UTF-8 character at the real end of a file' {
        $path = Join-Path $testDir 'cut.txt'
        [System.IO.File]::WriteAllBytes($path, [byte[]](0x61, 0x62, 0x63, 0x64, 0xC3))
        (Get-FileEncoding -FilePath $path).Encoding | Should -Not -Be 'UTF-8'
    }

    It 'handles empty file gracefully' {
        $path = Join-Path $testDir 'empty.txt'
        New-Item -Path $path -ItemType File | Out-Null

        $result = Get-FileEncoding -FilePath $path
        $result.Encoding   | Should -Be 'EMPTY'
        $result.Error      | Should -BeNullOrEmpty
        $result.SizeBytes  | Should -Be 0
    }

    It 'handles non-existent file gracefully' {
        $path = Join-Path $testDir 'does_not_exist.txt'

        $result = Get-FileEncoding -FilePath $path
        $result.Encoding | Should -BeNullOrEmpty
        $result.Error    | Should -Not -BeNullOrEmpty
    }

    It 'reports size in bytes' {
        $path = Join-Path $testDir 'sized.txt'
        $content = 'A' * 500
        [System.IO.File]::WriteAllText($path, $content)

        $result = Get-FileEncoding -FilePath $path
        $result.SizeBytes | Should -BeGreaterThan 0
    }
}

# ---------------------------------------------------------------------------
# Test-BOM helper tests
# ---------------------------------------------------------------------------

Describe 'Test-BOM' {

    It 'returns UTF-8-BOM for EF BB BF' {
        $buf = [byte[]]@(0xEF, 0xBB, 0xBF, 0x41)
        Test-BOM -Buffer $buf | Should -Be 'UTF-8-BOM'
    }

    It 'returns UTF-16-LE for FF FE' {
        $buf = [byte[]]@(0xFF, 0xFE, 0x41, 0x00)
        Test-BOM -Buffer $buf | Should -Be 'UTF-16-LE'
    }

    It 'returns UTF-16-BE for FE FF' {
        $buf = [byte[]]@(0xFE, 0xFF, 0x00, 0x41)
        Test-BOM -Buffer $buf | Should -Be 'UTF-16-BE'
    }

    It 'returns null for no BOM' {
        $buf = [byte[]]@(0x48, 0x65, 0x6C, 0x6C, 0x6F)  # 'Hello'
        Test-BOM -Buffer $buf | Should -BeNullOrEmpty
    }
}

# ---------------------------------------------------------------------------
# Export tests
# ---------------------------------------------------------------------------

Describe 'Export-ResultsCsv' {

    It 'writes a CSV file with expected columns' {
        $outPath = Join-Path $TestDrive 'out.csv'
        $results = @(
            [PSCustomObject]@{ Path = 'C:\test\a.txt'; Encoding = 'UTF-8'; Confidence = 0.99; SizeBytes = 100; Error = $null },
            [PSCustomObject]@{ Path = 'C:\test\b.txt'; Encoding = $null;    Confidence = $null; SizeBytes = 50;  Error = 'Access denied' }
        )

        Export-ResultsCsv -Results $results -OutputPath $outPath -RootPath 'C:\test'

        $outPath | Should -Exist
        $content = Get-Content $outPath -Raw
        $content | Should -Match 'UTF-8'
        $content | Should -Match 'Access denied'
    }
}

Describe 'Export-ResultsJson' {

    It 'writes a valid JSON file' {
        $outPath = Join-Path $TestDrive 'out.json'
        $results = @(
            [PSCustomObject]@{ Path = 'C:\test\a.txt'; Encoding = 'UTF-8'; Confidence = 0.99; SizeBytes = 100; Error = $null }
        )

        Export-ResultsJson -Results $results -OutputPath $outPath -RootPath 'C:\test'

        $outPath | Should -Exist
        $data = Get-Content $outPath -Raw | ConvertFrom-Json
        $data[0].encoding | Should -Be 'UTF-8'
        # A single result must still be written as an array
        (Get-Content $outPath -Raw).TrimStart() | Should -Match '^\['
    }
}

# ---------------------------------------------------------------------------
# Folder exclusion tests (full script)
# ---------------------------------------------------------------------------

Describe 'Detect-FileEncoding.ps1 folder exclusions' {

    BeforeAll {
        $script = Join-Path $PSScriptRoot '..\Detect-FileEncoding.ps1'
        # The scanned root itself sits inside an excluded folder name
        $root = Join-Path $TestDrive 'venv\project'
        foreach ($dir in 'node_modules\pkg', '.config', 'src') {
            New-Item -Path (Join-Path $root $dir) -ItemType Directory -Force | Out-Null
        }
        foreach ($file in 'node_modules\a.js', 'node_modules\pkg\b.js', '.config\c.txt', 'src\d.txt', 'e.txt') {
            [System.IO.File]::WriteAllText((Join-Path $root $file), 'text')
        }
    }

    It 'skips excluded folders below the root <Name>' -TestCases @(
        @{ Name = 'without trailing slash'; Suffix = '' }
        @{ Name = 'with trailing slash';    Suffix = '\' }
    ) {
        param ($Suffix)
        $out = Join-Path $TestDrive 'scan.json'
        & $script -Folder ($root + $Suffix) -Recursive -Output json -File $out
        $data = Get-Content $out -Raw | ConvertFrom-Json
        ($data.path | Sort-Object) -join ',' | Should -Be 'e.txt,src\d.txt'
    }

    It 'includes everything skipped by default with -Hidden' {
        $attributeHidden = Join-Path $root 'src\hidden.txt'
        [System.IO.File]::WriteAllText($attributeHidden, 'text')
        [System.IO.File]::SetAttributes($attributeHidden, 'Hidden')
        [System.IO.File]::WriteAllText((Join-Path $root 'mod.pyc'), 'text')

        $out = Join-Path $TestDrive 'hidden.json'
        & $script -Folder $root -Recursive -Hidden -Output json -File $out
        $data = Get-Content $out -Raw | ConvertFrom-Json
        ($data.path | Sort-Object) -join ',' |
            Should -Be '.config\c.txt,e.txt,mod.pyc,node_modules\a.js,node_modules\pkg\b.js,src\d.txt,src\hidden.txt'
        @($data | Where-Object { $_.error }).Count | Should -Be 0
    }
}

# ---------------------------------------------------------------------------
# Exit code tests (see SPEC 6)
# ---------------------------------------------------------------------------

Describe 'Detect-FileEncoding.ps1 exit codes' {

    BeforeAll {
        $script = Join-Path $PSScriptRoot '..\Detect-FileEncoding.ps1'
        $folder = Join-Path $TestDrive 'exit'
        New-Item -Path $folder -ItemType Directory | Out-Null
        $textFile = Join-Path $folder 'a.txt'
        [System.IO.File]::WriteAllText($textFile, 'text')
        $noFolder = Join-Path $TestDrive 'missing'
    }

    It 'returns 0 on success' {
        & $script -Folder $folder
        $LASTEXITCODE | Should -Be 0
    }

    It 'returns 2 for a missing folder' {
        & $script -Folder $noFolder 2>$null
        $LASTEXITCODE | Should -Be 2
    }

    It 'returns 2 when the path is a file' {
        & $script -Folder $textFile 2>$null
        $LASTEXITCODE | Should -Be 2
    }

    It 'returns 3 when the <Format> file cannot be written' -TestCases @(@{ Format = 'csv' }, @{ Format = 'json' }) {
        param ($Format)
        & $script -Folder $folder -Output $Format -File (Join-Path $noFolder "out.$Format") 2>$null
        $LASTEXITCODE | Should -Be 3
    }
}
