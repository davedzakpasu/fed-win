# Get-FileEncoding.ps1
# Encoding detection logic: BOM → .NET StreamReader → heuristic fallback.
# Part of the File Encoding Detector project.

# ISO-8859-1 maps every byte to the character with the same value, so byte patterns
# can be checked with regular expressions
$latin1 = [System.Text.Encoding]::GetEncoding(28591)

<#
.SYNOPSIS
    Returns the detected encoding of a single file.

.DESCRIPTION
    Uses a three-tier detection strategy:
      1. BOM (Byte Order Mark) inspection — 100% confidence
      2. .NET StreamReader with detectEncodingFromByteOrderMarks — ~80% confidence
      3. Heuristic UTF-16 / ASCII / UTF-8 / Western / binary classification — ~60% confidence

.PARAMETER FilePath
    Full path to the file to inspect.

.OUTPUTS
    PSCustomObject with: Path, Encoding, Confidence, SizeBytes, Error
#>
function Get-FileEncoding {
    [CmdletBinding()]
    param (
        [Parameter(Mandatory, ValueFromPipeline)]
        [string]$FilePath
    )

    process {
        $result = [PSCustomObject]@{
            Path       = $FilePath
            Encoding   = $null
            Confidence = $null
            SizeBytes  = 0
            Error      = $null
        }

        # --- File accessibility check ---
        try {
            # -Force: without it, files with the Windows hidden attribute are not found
            $fileInfo = Get-Item -LiteralPath $FilePath -Force -ErrorAction Stop
            $result.SizeBytes = $fileInfo.Length
        }
        catch {
            $result.Error = $_.Exception.Message
            return $result
        }

        # --- Empty file ---
        if ($result.SizeBytes -eq 0) {
            $result.Encoding   = 'EMPTY'
            $result.Confidence = $null
            return $result
        }

        # --- Read first bytes for BOM detection (up to 64 KB) ---
        $sampleSize = [Math]::Min(65536, $result.SizeBytes)
        try {
            $stream = [System.IO.File]::OpenRead($FilePath)
            $buffer = New-Object byte[] $sampleSize
            $bytesRead = $stream.Read($buffer, 0, $sampleSize)
            $stream.Close()
            if ($bytesRead -lt $sampleSize) { [Array]::Resize([ref]$buffer, $bytesRead) }
        }
        catch {
            $result.Error = $_.Exception.Message
            return $result
        }

        # --- Tier 1: BOM detection ---
        $bomResult = Test-BOM -Buffer $buffer
        if ($bomResult) {
            $result.Encoding   = $bomResult
            $result.Confidence = 1.0
            Write-Verbose "BOM detected: $bomResult for $FilePath"
            return $result
        }

        # --- Tier 2: .NET StreamReader detection ---
        try {
            $reader = New-Object System.IO.StreamReader($FilePath, $true)
            [void]$reader.Peek()   # Forces encoding detection
            $dotNetEncoding = $reader.CurrentEncoding.WebName.ToUpper()
            $reader.Close()

            # StreamReader defaults to UTF-8 when no BOM is found, which is unreliable.
            # Only trust it for non-default results.
            if ($dotNetEncoding -ne 'UTF-8') {
                $result.Encoding   = $dotNetEncoding
                $result.Confidence = 0.80
                Write-Verbose ".NET detected: $dotNetEncoding for $FilePath"
                return $result
            }
        }
        catch {
            Write-Verbose ".NET detection failed for ${FilePath}: $_"
        }

        # --- Tier 3: Heuristic (UTF-16 / ASCII / UTF-8 / Western / binary) ---
        $heuristicResult = Get-HeuristicEncoding -Buffer $buffer -Truncated:($result.SizeBytes -gt $bytesRead)
        $result.Encoding   = $heuristicResult.Encoding
        $result.Confidence = $heuristicResult.Confidence
        Write-Verbose "Heuristic detected: $($heuristicResult.Encoding) for $FilePath"
        return $result
    }
}


<#
.SYNOPSIS
    Checks the buffer for known Byte Order Marks.

.PARAMETER Buffer
    Byte array to inspect.

.OUTPUTS
    Encoding name string if a BOM is found, otherwise $null.
#>
function Test-BOM {
    [CmdletBinding()]
    param (
        [Parameter(Mandatory)]
        [byte[]]$Buffer
    )

    $len = $Buffer.Length

    # UTF-32 LE: FF FE 00 00
    if ($len -ge 4 -and $Buffer[0] -eq 0xFF -and $Buffer[1] -eq 0xFE -and
        $Buffer[2] -eq 0x00 -and $Buffer[3] -eq 0x00) {
        return 'UTF-32-LE'
    }

    # UTF-32 BE: 00 00 FE FF
    if ($len -ge 4 -and $Buffer[0] -eq 0x00 -and $Buffer[1] -eq 0x00 -and
        $Buffer[2] -eq 0xFE -and $Buffer[3] -eq 0xFF) {
        return 'UTF-32-BE'
    }

    # UTF-8 BOM: EF BB BF
    if ($len -ge 3 -and $Buffer[0] -eq 0xEF -and $Buffer[1] -eq 0xBB -and $Buffer[2] -eq 0xBF) {
        return 'UTF-8-BOM'
    }

    # UTF-16 LE: FF FE
    if ($len -ge 2 -and $Buffer[0] -eq 0xFF -and $Buffer[1] -eq 0xFE) {
        return 'UTF-16-LE'
    }

    # UTF-16 BE: FE FF
    if ($len -ge 2 -and $Buffer[0] -eq 0xFE -and $Buffer[1] -eq 0xFF) {
        return 'UTF-16-BE'
    }

    return $null
}


<#
.SYNOPSIS
    Classifies encoding heuristically by inspecting byte patterns.

.DESCRIPTION
    Checks whether the content is UTF-16 without a BOM, pure ASCII, valid UTF-8
    multi-byte, Western single-byte text (ISO-8859-1 / Windows-1252), or likely
    binary/unknown.

.PARAMETER Buffer
    Byte array sample to inspect.

.PARAMETER Truncated
    The buffer is only the start of a longer file, so a UTF-8 character cut off
    at the very end is not an error.

.OUTPUTS
    PSCustomObject with Encoding and Confidence properties.
#>
function Get-HeuristicEncoding {
    [CmdletBinding()]
    param (
        [Parameter(Mandatory)]
        [byte[]]$Buffer,

        [switch]$Truncated
    )

    # Plain text in a single-byte encoding or UTF-8 never contains NUL bytes
    if ([Array]::IndexOf($Buffer, [byte]0) -ge 0) {
        return Get-NulByteEncoding -Buffer $Buffer
    }

    # .NET checks whole buffers far faster than a PowerShell loop over the bytes
    if (-not [regex]::IsMatch($latin1.GetString($Buffer), '[^\x00-\x7F]')) {
        return [PSCustomObject]@{ Encoding = 'ASCII'; Confidence = 0.95 }
    }

    # A strict decoder ignores a character cut off at the end until it is flushed
    $decoder = (New-Object System.Text.UTF8Encoding($false, $true)).GetDecoder()
    try {
        [void]$decoder.GetCharCount($Buffer, 0, $Buffer.Length, (-not $Truncated))
        return [PSCustomObject]@{ Encoding = 'UTF-8'; Confidence = 0.60 }
    }
    catch [System.Text.DecoderFallbackException] {
        Write-Verbose 'Not valid UTF-8'
    }
    return Get-WesternEncoding -Buffer $Buffer
}


<#
.SYNOPSIS
    Classifies a buffer that contains NUL bytes as BOM-less UTF-16 or binary.

.DESCRIPTION
    Mostly-Latin text in UTF-16 has a NUL in every other byte: the odd offsets
    for little endian, the even offsets for big endian.

.PARAMETER Buffer
    Byte array sample to inspect.

.OUTPUTS
    PSCustomObject with Encoding and Confidence properties.
#>
function Get-NulByteEncoding {
    [CmdletBinding()]
    param (
        [Parameter(Mandatory)]
        [byte[]]$Buffer
    )

    $pairs = [int][Math]::Floor($Buffer.Length / 2)
    if ($pairs -eq 0) { return [PSCustomObject]@{ Encoding = 'UNKNOWN'; Confidence = $null } }

    # In a byte pair read as one UTF-16 unit, a NUL high byte gives a value below 0x100
    $asLittle = [System.Text.Encoding]::Unicode.GetString($Buffer, 0, $pairs * 2)
    $asBig    = [System.Text.Encoding]::BigEndianUnicode.GetString($Buffer, 0, $pairs * 2)
    $oddNuls  = $asLittle.Length - [regex]::Replace($asLittle, '[\x00-\xFF]+', '').Length
    $evenNuls = $asBig.Length - [regex]::Replace($asBig, '[\x00-\xFF]+', '').Length

    if ($oddNuls / $pairs -ge 0.5 -and $evenNuls / $pairs -le 0.05) {
        return [PSCustomObject]@{ Encoding = 'UTF-16-LE'; Confidence = 0.60 }
    }
    if ($evenNuls / $pairs -ge 0.5 -and $oddNuls / $pairs -le 0.05) {
        return [PSCustomObject]@{ Encoding = 'UTF-16-BE'; Confidence = 0.60 }
    }
    return [PSCustomObject]@{ Encoding = 'UNKNOWN'; Confidence = $null }
}


<#
.SYNOPSIS
    Classifies non-UTF-8 content as Western single-byte text or unknown.

.DESCRIPTION
    Western text is mostly ASCII with a few accented letters. Content with
    control characters, bytes undefined in Windows-1252, or many high bytes
    (typical of Cyrillic, Greek or Asian encodings) is reported as UNKNOWN.

.PARAMETER Buffer
    Byte array sample to inspect.

.OUTPUTS
    PSCustomObject with Encoding and Confidence properties.
#>
function Get-WesternEncoding {
    [CmdletBinding()]
    param (
        [Parameter(Mandatory)]
        [byte[]]$Buffer
    )

    $unknown = [PSCustomObject]@{ Encoding = 'UNKNOWN'; Confidence = $null }

    $text = $latin1.GetString($Buffer)

    # Control characters, or bytes not assigned in Windows-1252
    if ([regex]::IsMatch($text, '[\x00-\x08\x0B\x0E-\x1F\x7F\x81\x8D\x8F\x90\x9D]')) { return $unknown }

    $high  = $text.Length - [regex]::Replace($text, '[\x80-\xFF]+', '').Length
    $hasC1 = [regex]::IsMatch($text, '[\x80-\x9F]')

    if ($high / $Buffer.Length -gt 0.3) { return $unknown }

    # 0x80-0x9F are control codes in ISO-8859-1 but printable in Windows-1252
    $name = if ($hasC1) { 'WINDOWS-1252' } else { 'ISO-8859-1' }
    return [PSCustomObject]@{ Encoding = $name; Confidence = 0.40 }
}
