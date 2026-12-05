/* Shared launch options for the browser tests.
   Default: Microsoft Edge (what Iris runs in on Windows).
   Override: IRIS_BROWSER_EXECUTABLE=/path/to/chromium  or  IRIS_BROWSER_CHANNEL=chrome */
module.exports = function launchOptions() {
  const options = { headless: true };
  if (process.env.IRIS_BROWSER_EXECUTABLE) {
    options.executablePath = process.env.IRIS_BROWSER_EXECUTABLE;
    options.args = ['--no-sandbox'];
  } else {
    options.channel = process.env.IRIS_BROWSER_CHANNEL || 'msedge';
  }
  return options;
};
