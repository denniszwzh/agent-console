# Agent Console client setup for Windows (Windows PowerShell 5.1 and PowerShell 7).
#
# Checks that cert.pem next to this script has the expected SHA-256 fingerprint, then adds it to the
# current user's "Trusted Root Certification Authorities" store, so Edge and Chrome open Agent Console
# without a certificate warning. Nothing is changed for other users and no administrator rights are needed.
#
#   powershell -ExecutionPolicy Bypass -File .\setup-client.ps1             add the certificate
#   powershell -ExecutionPolicy Bypass -File .\setup-client.ps1 -Remove     remove it again
#   powershell -ExecutionPolicy Bypass -File .\setup-client.ps1 -CheckOnly  only check the fingerprint
#
# Exit code: 0 on success, 1 on failure. The script never asks for input; Windows itself asks you to
# confirm adding or removing a trusted root certificate.

param([switch]$Remove, [switch]$CheckOnly, [string]$StoreName = 'Root')

$Expected = '__AC_FINGERPRINT__'
$Label = '__AC_LABEL__'
$Urls = '__AC_URLS__'
$FriendlyName = "Agent Console ($Label)"

$certPath = Join-Path $PSScriptRoot 'cert.pem'
if (-not (Test-Path -LiteralPath $certPath)) {
    Write-Host "cert.pem was not found next to this script ($certPath)."
    exit 1
}
try {
    $cert = New-Object System.Security.Cryptography.X509Certificates.X509Certificate2($certPath)
} catch {
    Write-Host "cert.pem cannot be read: $($_.Exception.Message)"
    exit 1
}

$sha256 = [System.Security.Cryptography.SHA256]::Create()
$actual = ([System.BitConverter]::ToString($sha256.ComputeHash($cert.RawData)) -replace '-', '').ToUpperInvariant()
$wanted = ($Expected -replace '[:\s]', '').ToUpperInvariant()
if ($actual -ne $wanted) {
    Write-Host 'The certificate in cert.pem does not match this kit. Do not use it.'
    Write-Host "  expected SHA-256: $wanted"
    Write-Host "  cert.pem SHA-256: $actual"
    Write-Host 'Make a new kit on the Agent Console computer with "agent-console client-kit" and copy it again.'
    exit 1
}
if ($CheckOnly) {
    Write-Host 'Fingerprint OK'
    exit 0
}

$thumbprint = $cert.Thumbprint
$storePath = "Cert:\CurrentUser\$StoreName"
$store = New-Object System.Security.Cryptography.X509Certificates.X509Store($StoreName, [System.Security.Cryptography.X509Certificates.StoreLocation]::CurrentUser)
$readOnly = [System.Security.Cryptography.X509Certificates.OpenFlags]::ReadOnly
$readWrite = [System.Security.Cryptography.X509Certificates.OpenFlags]::ReadWrite

# Certificates in the store whose thumbprint matches cert.pem (re-read from the store on every call).
function Get-Trusted {
    $store.Open($readOnly)
    try {
        return @($store.Certificates | Where-Object { $_.Thumbprint -eq $thumbprint })
    } finally {
        $store.Close()
    }
}

# Sets the friendly name on the copy inside the store; a failure only costs the label.
function Set-StoredFriendlyName {
    try {
        $store.Open($readWrite)
        foreach ($c in @($store.Certificates | Where-Object { $_.Thumbprint -eq $thumbprint })) {
            $c.FriendlyName = $FriendlyName
        }
    } catch {
        Write-Host "Could not set the name '$FriendlyName': $($_.Exception.Message)"
    } finally {
        $store.Close()
    }
}

if ($Remove) {
    $found = @(Get-Trusted)
    if ($found.Count -eq 0) {
        Write-Host "This certificate is not in $storePath; nothing to remove."
        exit 0
    }
    Write-Host 'Windows will ask you to confirm the removal; choose Yes.'
    try {
        $store.Open($readWrite)
        foreach ($c in $found) { $store.Remove($c) }
    } catch {
        Write-Host "Removing the certificate failed: $($_.Exception.Message)"
    } finally {
        $store.Close()
    }
    if (@(Get-Trusted).Count -ne 0) {
        Write-Host 'The certificate is still trusted. If you chose No, run this script with -Remove again and choose Yes.'
        exit 1
    }
    Write-Host "The certificate was removed from $storePath."
    exit 0
}

# Older Agent Console certificates for the same name are listed, never removed.
$store.Open($readOnly)
try {
    $older = @($store.Certificates | Where-Object {
        $_.Thumbprint -ne $thumbprint -and ($_.FriendlyName -eq $FriendlyName -or $_.Subject -eq "CN=$Label")
    })
} finally {
    $store.Close()
}
foreach ($o in $older) {
    Write-Host "An older Agent Console certificate is still trusted: $($o.Subject), valid until $($o.NotAfter)."
    Write-Host '  It is no longer needed. To remove it, run:'
    Write-Host "  Get-ChildItem $storePath\$($o.Thumbprint) | Remove-Item"
}

$existing = @(Get-Trusted)
if ($existing.Count -gt 0) {
    Write-Host "Already trusted (SHA-256 $actual)."
    if ($existing[0].FriendlyName -ne $FriendlyName) { Set-StoredFriendlyName }
} else {
    Write-Host 'Windows will ask you to confirm; choose Yes.'
    $cert.FriendlyName = $FriendlyName
    try {
        $store.Open($readWrite)
        $store.Add($cert)
    } catch {
        Write-Host "Adding the certificate failed: $($_.Exception.Message)"
    } finally {
        $store.Close()
    }
    $existing = @(Get-Trusted)
    if ($existing.Count -eq 0) {
        Write-Host 'The certificate was not added. If you chose No, run this script again and choose Yes.'
        exit 1
    }
    if ($existing[0].FriendlyName -ne $FriendlyName) { Set-StoredFriendlyName }
    Write-Host "The certificate is now trusted for your user account (SHA-256 $actual)."
}

Write-Host ''
Write-Host 'Close every Edge and Chrome window, then open:'
foreach ($u in ($Urls -split ' ')) {
    if ($u) { Write-Host "  $u" }
}
exit 0
