// Browser test: loads rst-playground in real browsers and verifies rST rendering
// and URL fragment loading/sharing.
// See the "Testing" section in the README for how to run it.

import assert from "node:assert/strict";
import { chromium, firefox } from "playwright";

// Open index.xhtml as a file, with no local server running (a hard requirement for this project)
const pageUrl = new URL("../index.xhtml", import.meta.url).href;

const sampleText = `
Title
=====

Some *emphasis* and **strong** text.

* first item
* second item

.. code:: python

   print("hello")
`;

const unicodeAndSpecialText = `Café & 日本語
=============

1 + 1 = 2, 100% ready, #tag`;

function getInputValue(page) {
  return page.evaluate(() => document.getElementById("rst-input").value);
}

function attachProblemListeners(page, problems) {
  // Collect anything the page reports as broken while it loads and converts the text
  page.on("pageerror", (error) => problems.push(`Uncaught error: ${error.message}`));
  page.on("console", (message) => {
    if (message.type() === "error") problems.push(`Console error: ${message.text()}`);
  });
  page.on("requestfailed", (request) =>
    problems.push(`Failed request: ${request.url()} (${request.failure()?.errorText})`)
  );
  page.on("response", (response) => {
    if (response.status() >= 400) problems.push(`HTTP error ${response.status()}: ${response.url()}`);
  });
}

for (const [name, browserType] of [
  ["Chromium", chromium],
  ["Firefox", firefox],
]) {
  const browser = await browserType.launch();
  const problems = [];
  try {
    // Share a browser context across navigations so cached CDN assets (Pyodide, docutils)
    // don't have to be re-downloaded for every sub-test.
    const context = await browser.newContext();
    const page = await context.newPage();
    attachProblemListeners(page, problems);

    await page.goto(pageUrl);

    // Wait for the page to indicate that it is ready before interacting with it.
    // The output frame says "Ready in <N> s." once Pyodide and docutils have loaded.
    // They are downloaded from a CDN, so allow plenty of time (2 minutes).
    await page.waitForFunction(
      () => document.getElementById("html-output").contentDocument.body.textContent.includes("Ready in"),
      null,
      { timeout: 120_000 }
    );

    // When opened without a URL fragment, the textarea should remain empty.
    assert.equal(await getInputValue(page), "");

    // Fill the input with sample rST text to trigger the conversion.
    // The conversion starts shortly after the text changes, so wait for a few moments for it to complete.
    await page.fill("#rst-input", sampleText);
    await page.waitForFunction(() => document.getElementById("html-output").contentDocument.querySelector("h1"), null, {
      timeout: 30_000,
    });
    // Wait for the iframe's webfonts to finish loading into the shared browser cache so
    // subsequent re-renders in this test don't abort an in-flight font download.
    await page.evaluate(() => document.getElementById("html-output").contentDocument.fonts.ready);

    // Extract the converted HTML content from the output frame.
    const output = await page.evaluate(() => {
      const doc = document.getElementById("html-output").contentDocument;
      return {
        title: doc.querySelector("h1").textContent,
        emphasis: doc.querySelector("em")?.textContent,
        strong: doc.querySelector("strong")?.textContent,
        listItems: doc.querySelectorAll("li").length,
        // Syntax highlighting (done by pygments) wraps the parts of the code in <span> elements
        highlightedCodeParts: doc.querySelectorAll("pre.code span").length,
      };
    });

    // Verify that the extracted content matches the expected structure and values.
    assert.equal(output.title, "Title");
    assert.equal(output.emphasis, "emphasis");
    assert.equal(output.strong, "strong");
    assert.equal(output.listItems, 2);
    assert.ok(output.highlightedCodeParts > 0, "the code block should be syntax-highlighted");

    // Verify the "Copy link" button updates the URL fragment to match the current input
    // and provides confirmation feedback.
    await page.click("#copy-link");
    await page.waitForFunction(() => document.getElementById("copy-link").textContent !== "Copy link", null, {
      timeout: 5_000,
    });
    const shareState = await page.evaluate(() => ({
      hash: window.location.hash,
      buttonText: document.getElementById("copy-link").textContent,
    }));
    assert.equal(shareState.hash, `#${encodeURIComponent(sampleText)}`);
    assert.ok(
      shareState.buttonText === "Copied!" || shareState.buttonText === "Link updated",
      `unexpected copy button feedback: ${shareState.buttonText}`
    );

    // Verify clearing the input clears the URL fragment cleanly (without leaving a trailing "#").
    await page.fill("#rst-input", "");
    await page.waitForFunction(() => window.location.hash === "" && !window.location.href.endsWith("#"), null, {
      timeout: 5_000,
    });

    // Verify updating the URL fragment via hashchange loads multiline, Unicode, and special characters
    // (including "+", "%", and "#") and re-renders the output.
    await page.evaluate((encoded) => {
      window.location.hash = `#${encoded}`;
    }, encodeURIComponent(unicodeAndSpecialText));
    await page.waitForFunction(
      () => document.getElementById("html-output").contentDocument.querySelector("h1")?.textContent === "Café & 日本語",
      null,
      { timeout: 30_000 }
    );
    assert.equal(await getInputValue(page), unicodeAndSpecialText);
    const unicodeParagraph = await page.evaluate(
      () => document.getElementById("html-output").contentDocument.querySelector("p")?.textContent
    );
    assert.equal(unicodeParagraph, "1 + 1 = 2, 100% ready, #tag");

    // Verify malformed percent-encoding in the URL fragment does not throw an error
    // and falls back to the raw fragment text.
    await page.evaluate(() => {
      window.location.hash = "#100% ready";
    });
    await page.waitForFunction(
      () => document.getElementById("html-output").contentDocument.querySelector("p")?.textContent?.includes("100%"),
      null,
      { timeout: 30_000 }
    );
    assert.ok((await getInputValue(page)).includes("100%"));

    // Verify opening the page directly with a URL fragment (fresh page load) populates
    // the textarea immediately and renders it automatically once Pyodide is ready.
    const fragmentPage = await context.newPage();
    attachProblemListeners(fragmentPage, problems);
    await fragmentPage.goto(`${pageUrl}#Hello%20World`);
    assert.equal(await getInputValue(fragmentPage), "Hello World");
    await fragmentPage.waitForFunction(
      () => document.getElementById("html-output").contentDocument.querySelector("p")?.textContent === "Hello World",
      null,
      { timeout: 120_000 }
    );
    await fragmentPage.evaluate(() => document.getElementById("html-output").contentDocument.fonts.ready);

    // Verify opening the page directly with a malformed URL fragment does not break loading.
    const malformedPage = await context.newPage();
    attachProblemListeners(malformedPage, problems);
    await malformedPage.goto(`${pageUrl}#50%`);
    assert.equal(await getInputValue(malformedPage), "50%");
    await malformedPage.waitForFunction(
      () => document.getElementById("html-output").contentDocument.querySelector("p")?.textContent === "50%",
      null,
      { timeout: 120_000 }
    );
    await malformedPage.evaluate(() => document.getElementById("html-output").contentDocument.fonts.ready);

    assert.deepEqual(problems, []);

    console.log(`${name}: OK`);
  } catch (error) {
    // Print the problems collected from the page (if any), and then re-throw the error.
    // This helps find the cause of failures that would otherwise show only a generic message,
    // such as timeouts while waiting for external resources to load.
    if (problems.length > 0) console.error(`${name}: problems reported by the page:\n${problems.join("\n")}`);
    throw error;
  } finally {
    await browser.close();
  }
}
