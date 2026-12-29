const inputTextarea = document.getElementById("rst-input");
const outputFrame = document.getElementById("html-output");
const copyLinkButton = document.getElementById("copy-link");

// Check if the browser supports WebAssembly
if (!("WebAssembly" in window)) {
  const pre = document.createElement("pre");
  pre.textContent = "This website requires WebAssembly because it depends on Pyodide to run docutils in the browser";
  outputFrame.srcdoc = pre.outerHTML;
}

// Read and decode rST text from the URL fragment (everything after "#").
// Returns null when the fragment is empty.
function getRstFromUrlFragment() {
  const fragment = window.location.hash.slice(1);
  if (!fragment) return null;

  try {
    return decodeURIComponent(fragment);
  } catch {
    // Fall back to the raw fragment text if it contains malformed percent-encoding (e.g. a lone "%"),
    // rather than failing with a URIError.
    return fragment;
  }
}

// Build a shareable URL that encodes the given rST text in the URL fragment.
function buildShareUrl(rstText) {
  const url = new URL(window.location.href);
  // Omit the "#" when the input is empty so the shared URL stays clean.
  url.hash = rstText ? `#${encodeURIComponent(rstText)}` : "";
  return url.href;
}

// Keep the address bar in sync with the current input without adding new history entries
// (so the browser's Back button keeps working normally).
function updateUrlFragment() {
  const shareUrl = buildShareUrl(inputTextarea.value);
  if (shareUrl === window.location.href) return;
  try {
    history.replaceState(null, "", shareUrl);
  } catch {
    // Ignore errors if the browser rejects updating the URL (e.g. for very long input).
  }
}

// Set up input textarea to trigger conversion whenever its content changes (typing, pasting, etc.)
inputTextarea.addEventListener("input", debouncedConvert);
copyLinkButton.addEventListener("click", copyShareLink);

// Update the textarea and rendered output if the user edits the URL fragment
// or navigates between fragments with the browser's Back/Forward buttons.
window.addEventListener("hashchange", () => {
  clearTimeout(convertTimer);
  inputTextarea.value = getRstFromUrlFragment() ?? "";
  rstToHtml();
});

// Activate controls that are inert if JavaScript is disabled
inputTextarea.disabled = false;
copyLinkButton.disabled = false;
inputTextarea.placeholder = "Enter reStructuredText content here.";
outputFrame.contentDocument.write("<!DOCTYPE html> Initializing...\n");

// Initialize Pyodide
async function main() {
  const startTime = Date.now();
  // Load Pyodide along with the required packages to run docutils.
  // The `pygments` package is included to support code blocks with language specifiers
  // (they automatically trigger syntax highlighting)
  let pyodide = await loadPyodide({ packages: ["docutils", "pygments"] });
  const elapsedTime = ((Date.now() - startTime) / 1000).toFixed(1);
  outputFrame.contentDocument.write(`Ready in ${elapsedTime}s.\n`);
  // This makes the browser favicon stop the loading spinner
  outputFrame.contentDocument.close();

  return pyodide;
}
let pyodideReadyPromise = main();

// Define the conversion delay timer outside the delaying function itself
// so it can be reused (i.e. reset) across function calls.
let convertTimer;

// Debounced (delayed) auto-conversion function.
// This function runs whenever the input text changes,
// and schedules the rST-to-HTML conversion after a short delay.
// Each time it runs, it resets the delay timer — so the conversion
// only happens once the user stops typing for long enough.
// (Without this, the conversion would run on every keystroke.)
function debouncedConvert() {
  // Cancel the previous countdown, if any
  clearTimeout(convertTimer);
  // Start a new countdown of 300 milliseconds and update the URL and rendered output when it ends
  convertTimer = setTimeout(() => {
    updateUrlFragment();
    rstToHtml();
  }, 300);
}

let copyFeedbackTimer;

// Copy a shareable link for the current input to the clipboard and show brief feedback.
async function copyShareLink() {
  const shareUrl = buildShareUrl(inputTextarea.value);
  updateUrlFragment();

  let copied = false;
  if (navigator.clipboard && navigator.clipboard.writeText) {
    try {
      await navigator.clipboard.writeText(shareUrl);
      copied = true;
    } catch {
      // Clipboard access may be blocked in some contexts; the URL in the address bar was
      // still updated above so the user can copy it manually.
    }
  }

  clearTimeout(copyFeedbackTimer);
  copyLinkButton.textContent = copied ? "Copied!" : "Link updated";
  copyFeedbackTimer = setTimeout(() => {
    copyLinkButton.textContent = "Copy link";
  }, 2000);
}

async function rstToHtml() {
  let pyodide = await pyodideReadyPromise;

  // We pass the textarea contents as a variable
  // instead of interpolating them into the code below.
  // For the reasoning, see the description of commit 40037ef37.
  pyodide.globals.set("input_text", inputTextarea.value);

  // Python code to parse a rST string into HTML using docutils
  // See: https://docutils.sourceforge.io/docs/api/publisher.html#publish-string
  // Note: the `decode()` is needed to convert `publish_string()`'s output
  // from a bytestring to a plain string. See https://stackoverflow.com/a/606199/266309.
  let htmlString = await pyodide.runPythonAsync(`
    from docutils.core import publish_string
    publish_string(input_text, writer_name="html5").decode("utf-8")
  `);

  // Modify the output HTML string to include the docutils-iframe.css file.
  const parser = new DOMParser();
  const doc = parser.parseFromString(htmlString, "text/html");
  const linkTag = doc.createElement("link");
  linkTag.rel = "stylesheet";
  linkTag.href = "css/docutils-iframe.css";
  doc.head.appendChild(linkTag);
  htmlString = "<!DOCTYPE html>\n" + doc.documentElement.outerHTML;

  outputFrame.srcdoc = htmlString;
}

// If the page was opened with rST text in the URL fragment, load it into the textarea
// right away and render it as soon as Pyodide finishes initializing.
const initialRst = getRstFromUrlFragment();
if (initialRst !== null) {
  inputTextarea.value = initialRst;
  rstToHtml();
}
