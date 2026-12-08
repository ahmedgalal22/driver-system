param(
    [Parameter(Mandatory=$true)][int]$ProcessId
)
# Static script - never interpolates filesystem paths
# Retrieves Win32_Process for given PID via CIM
try {
    $proc = Get-CimInstance -ClassName Win32_Process -Filter "ProcessId=$ProcessId" -ErrorAction Stop
    if (-not $proc) {
        Write-Output '{"found":false}'
        exit 0
    }
    # Handle potential multiple results (should be one)
    if ($proc -is [array]) { $proc = $proc[0] }
    $obj = @{
        found = $true
        pid = $proc.ProcessId
        exe = $proc.ExecutablePath
        cmd = $proc.CommandLine
    }
    $json = $obj | ConvertTo-Json -Compress
    Write-Output $json
    exit 0
} catch {
    # On error, output unknown indicator via stderr and exit 1
    Write-Error $_.Exception.Message
    exit 1
}
