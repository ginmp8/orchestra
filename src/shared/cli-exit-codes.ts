// The CLI's distinct exit codes (#898, spec #890). A refusal / failure is 1; a wait that gave up is its OWN code, so a caller tells « reached » from « timed out » from « failed ».

/** `orchestra agent wait --timeout D` expired before the state was reached — the `timeout(1)` convention, never the failure code 1 nor verify-landed's 2. */
export const WAIT_TIMEOUT_EXIT_CODE = 124;
