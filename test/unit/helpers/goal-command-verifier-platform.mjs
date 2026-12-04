// For tests that must admit a real Goal with a command criterion. Keep this
// platform-only: on macOS a broken sandbox must fail these integrations.
export const realCommandVerifierOnly = {
  skip: process.platform !== 'darwin' && 'Real Goal command criteria require macOS sandbox-exec',
};
