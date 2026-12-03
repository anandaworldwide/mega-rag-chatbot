/**
 * @jest-environment jsdom
 *
 * Widget window position and init guards for issue #331.
 * The CSS test parses rules because jsdom does not compute stylesheet position.
 */
import fs from "fs";
import path from "path";

const PLUGIN_DIR = path.resolve(__dirname, "../../../wordpress/plugins/ananda-ai-chatbot");
const CHATBOT_CSS = path.join(PLUGIN_DIR, "assets/css/chatbot.css");
const CHATBOT_JS = path.join(PLUGIN_DIR, "assets/js/chatbot.js");

type CssDeclaration = {
  property: string;
  value: string;
};

function stripCssComments(css: string): string {
  return css.replace(/\/\*[\s\S]*?\*\//g, "");
}

function extractRuleBody(css: string, selector: string): string | null {
  const source = stripCssComments(css);
  const needle = `${selector} {`;
  let searchFrom = 0;

  while (searchFrom < source.length) {
    const idx = source.indexOf(needle, searchFrom);
    if (idx === -1) {
      return null;
    }

    let selectorStart = idx;
    while (selectorStart > 0 && source[selectorStart - 1] !== "}" && source[selectorStart - 1] !== "{") {
      selectorStart -= 1;
    }
    const fullSelector = source.slice(selectorStart, idx + selector.length).trim();
    if (fullSelector !== selector) {
      searchFrom = idx + 1;
      continue;
    }

    const openBrace = source.indexOf("{", idx + selector.length);
    if (openBrace === -1) {
      return null;
    }

    let depth = 1;
    let cursor = openBrace + 1;
    while (cursor < source.length && depth > 0) {
      const ch = source[cursor];
      if (ch === "{") {
        depth += 1;
      } else if (ch === "}") {
        depth -= 1;
      }
      cursor += 1;
    }
    return source.slice(openBrace + 1, cursor - 1);
  }

  return null;
}

function parseDeclarations(body: string): CssDeclaration[] {
  return body
    .split(";")
    .map((part) => part.trim())
    .filter(Boolean)
    .map((part) => {
      const colon = part.indexOf(":");
      if (colon === -1) {
        return null;
      }
      return {
        property: part.slice(0, colon).trim().toLowerCase(),
        value: part
          .slice(colon + 1)
          .trim()
          .replace(/\s*!important\s*$/i, "")
          .trim()
          .toLowerCase(),
      };
    })
    .filter((decl): decl is CssDeclaration => decl !== null);
}

function lastPositionValue(body: string): string | undefined {
  const positions = parseDeclarations(body).filter((decl) => decl.property === "position");
  return positions.at(-1)?.value;
}

function widgetMarkup(includeCloseButton: boolean): string {
  const closeButton = includeCloseButton
    ? '<span id="aichatbot-close"><i class="fas fa-chevron-down"></i></span>'
    : "";

  return `
    <div id="aichatbot-bubble">
      <span class="aichatbot-tooltip">Click to chat</span>
    </div>
    <div id="aichatbot-window" style="display:none;">
      <div id="aichatbot-header">
        <h3>Vivek</h3>
        <div class="aichatbot-header-controls">
          ${closeButton}
        </div>
      </div>
      <div id="aichatbot-messages"></div>
      <div id="aichatbot-input-container">
        <textarea id="aichatbot-input" rows="1"></textarea>
        <button id="aichatbot-send" type="button">Send</button>
      </div>
    </div>
  `;
}

function installPluginGlobals() {
  const data = {
    ajaxUrl: "https://example.com/wp-admin/admin-ajax.php",
    nonce: "test-nonce",
    vercelUrl: "https://example.test",
    enableIntercom: "0",
  };
  Object.assign(globalThis, { aichatbotData: data });
  Object.assign(window, { aichatbotData: data, aichatbotInitialized: false });
}

function loadChatbotScript() {
  installPluginGlobals();
  window.eval(fs.readFileSync(CHATBOT_JS, "utf8"));
}

describe("WordPress chatbot window CSS position", () => {
  const css = fs.readFileSync(CHATBOT_CSS, "utf8");

  it("keeps #aichatbot-window position:fixed without a relative override", () => {
    const windowRule = extractRuleBody(css, "#aichatbot-window");
    expect(windowRule).not.toBeNull();

    const declarations = parseDeclarations(windowRule as string);
    const positionValues = declarations.filter((decl) => decl.property === "position").map((decl) => decl.value);

    expect(positionValues).toContain("fixed");
    expect(positionValues).not.toContain("relative");
    expect(lastPositionValue(windowRule as string)).toBe("fixed");
  });

  it("does not require body.intercom-enabled for the fixed window position", () => {
    const windowRule = extractRuleBody(css, "#aichatbot-window");
    const intercomRule = extractRuleBody(css, ".intercom-enabled #aichatbot-window");

    expect(windowRule).not.toBeNull();
    expect(lastPositionValue(windowRule as string)).toBe("fixed");
    expect(intercomRule).not.toBeNull();
    expect(intercomRule).toMatch(/position:\s*fixed/i);
    expect(intercomRule).toMatch(/right:\s*20px/i);
  });
});

describe("WordPress chatbot init guards", () => {
  beforeEach(() => {
    document.body.innerHTML = widgetMarkup(true);
    window.aichatbotInitialized = false;
    sessionStorage.clear();
    localStorage.clear();
  });

  it("still opens the window from a bubble click when the close button is missing", () => {
    const closeButton = document.getElementById("aichatbot-close");
    closeButton?.remove();
    expect(document.getElementById("aichatbot-close")).toBeNull();

    expect(() => loadChatbotScript()).not.toThrow();

    const bubble = document.getElementById("aichatbot-bubble");
    const chatWindow = document.getElementById("aichatbot-window");
    expect(bubble).not.toBeNull();
    expect(chatWindow).not.toBeNull();
    expect(chatWindow?.style.display).toBe("none");

    bubble?.dispatchEvent(new MouseEvent("click", { bubbles: true }));

    expect(chatWindow?.style.display).toBe("flex");
    expect(document.body.classList.contains("aichatbot-window-open")).toBe(true);
  });
});
