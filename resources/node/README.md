# Bundled Node.js sidecar for Electron


This directory must contain the standalone Windows Node.js 22.22.3 runtime for the backend sidecar.


## Required file for Windows packaging

```
resources/node/node.exe  (Windows x64, Node 22.22.3)
```


## How to obtain

1. On a Windows build machine with internet:

   ```powershell
   Invoke-WebRequest -Uri https://nodejs.org/dist/v22.22.3/node-v22.22.3-win-x64.zip -OutFile node.zip
   Expand-Archive node.zip -DestinationPath node-extract
   Copy-Item node-extract/node-v22.22.3-win-x64/node.exe resources/node/node.exe
   ```

2. Or download manually from https://nodejs.org/dist/v22.22.3/

3. Verify:

   ```powershell
   resources\node\node.exe -v  # must print v22.22.3
   ```

## Development fallback

In development (`app.isPackaged === false`), if `resources/node/node.exe` is missing,
Electron will fallback to `process.execPath` (system Node) if it is Node 22.22.3.

For packaged builds, the sidecar **must** be present — the installer must not depend on system Node.

## Why sidecar, not utilityProcess

- `node:sqlite` (DatabaseSync) is built into Node 22.22.3; Electron's Node may not include it in all versions.
- Sidecar isolates backend event loop from Electron main (no UI jank during BEGIN IMMEDIATE).
- Graceful SIGTERM → closeDB() is identical to current server/index.js shutdown.

