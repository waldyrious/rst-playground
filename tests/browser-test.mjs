// Browser test: loads rst-playground in real browsers, types some rST,
// checks that it is converted to HTML, and verifies Docutils security restrictions.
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

const unsafeDirectivesText = `.. raw:: html

   <p id="raw-injected">Injected HTML</p>

.. include:: /etc/passwd

Safe *content*.`;

for (const [name, browserType] of [
  ["Chromium", chromium],
  ["Firefox", firefox],
]) {
  const browser = await browserType.launch();
  const problems = [];
  try {
    const page = await browser.newPage();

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

    await page.goto(pageUrl);

    // Wait for the page to indicate that it is ready before interacting with it.
    // The output frame says "Ready in <N> s." once Pyodide and docutils have loaded.
    // They are downloaded from a CDN, so allow plenty of time (2 minutes).
    await page.waitForFunction(
      () => document.getElementById("html-output").contentDocument.body.textContent.includes("Ready in"),
      null,
      { timeout: 120_000 }
    );

    // Fill the input with sample rST text to trigger the conversion.
    // The conversion starts shortly after the text changes, so wait for a few moments for it to complete.
    await page.fill("#rst-input", sampleText);
    await page.waitForFunction(() => document.getElementById("html-output").contentDocument.querySelector("h1"), null, {
      timeout: 30_000,
    });
    // Wait for the iframe's webfonts to finish loading into the browser cache so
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

    // Verify Docutils security restrictions: `raw` and `include` directives must be disabled
    // while safe rST in the same document still renders.
    await page.fill("#rst-input", unsafeDirectivesText);
    await page.waitForFunction(
      () => document.getElementById("html-output").contentDocument.querySelector("em")?.textContent === "content",
      null,
      { timeout: 30_000 }
    );
    await page.evaluate(() => document.getElementById("html-output").contentDocument.fonts.ready);
    const securityOutput = await page.evaluate(() => {
      const doc = document.getElementById("html-output").contentDocument;
      return {
        rawInjected: Boolean(doc.getElementById("raw-injected")),
        bodyText: doc.body.textContent,
        emphasis: doc.querySelector("em")?.textContent,
      };
    });
    assert.equal(securityOutput.rawInjected, false, "raw HTML must not be injected when raw_enabled is False");
    assert.ok(securityOutput.bodyText.includes('"raw" directive disabled'), "expected disabled raw directive warning");
    assert.ok(
      securityOutput.bodyText.includes('"include" directive disabled'),
      "expected disabled include directive warning"
    );
    assert.equal(securityOutput.emphasis, "content");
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
