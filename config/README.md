# Configuration inputs (planned)

No actual configuration or credentials are included. Phase 1 should define and validate the minimal inputs, using Worker secrets for `AIOMETADATA_MANIFEST_URL`, `ANISYNC_MANIFEST_URL` and `INSTALL_TOKEN` (proposed names). Any configuration authorization secret must be separate. Use ignored local variables for development. Non-secret catalog preferences may be a local versioned config or later persisted if justified. Do not expose arbitrary upstream URL input to unauthenticated users.
