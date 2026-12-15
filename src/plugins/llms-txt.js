const fs = require("fs");
const path = require("path");

// Writes /llms.txt (https://llmstxt.org) from the docs sidebar at build time,
// so AI assistants get an up-to-date index of the documentation.
// For the default locale it also writes /llms-full.txt with the text of every doc in sidebar order,
// and adds FAQPage structured data to docs that have a "## FAQ" section of "**Question?** Answer." paragraphs.
module.exports = function llmsTxtPlugin(context, options) {
  let version = null;

  function collectDocIds(item, ids) {
    if (typeof item === "string") {
      ids.push(item);
    } else if (item.type === "doc" || item.type === "ref") {
      ids.push(item.id);
    } else if (item.type === "category") {
      if (item.link && item.link.type === "doc") {
        ids.push(item.link.id);
      }
      (item.items || []).forEach((child) => collectDocIds(child, ids));
    }
    return ids;
  }

  // The Markdown of a doc without front matter, MDX imports and exports, and with headings one level down.
  function readDocText(doc) {
    const file = doc.source.replace(/^@site/, context.siteDir);
    if (!fs.existsSync(file)) {
      return "";
    }
    let inFence = false;
    return fs
      .readFileSync(file, "utf8")
      .replace(/\r\n/g, "\n")
      .replace(/^---\n[\s\S]*?\n---\n/, "")
      .replace(/^[ \t]*```mdx-code-block\n[\s\S]*?\n[ \t]*```[ \t]*$/gm, "")
      .split("\n")
      .filter((line) => inFence || !/^(import|export) /.test(line))
      .map((line) => {
        if (/^\s*(```|~~~)/.test(line)) {
          inFence = !inFence;
          return line;
        }
        return !inFence && /^#{1,5} /.test(line) ? `#${line}` : line;
      })
      .join("\n")
      .replace(/\n{3,}/g, "\n\n")
      .trim();
  }

  function stripTags(html) {
    return html
      .replace(/<[^>]+>/g, "")
      .replace(/&quot;/g, "\"")
      .replace(/&#x27;|&#39;/g, "'")
      .replace(/&lt;/g, "<")
      .replace(/&gt;/g, ">")
      .replace(/&amp;/g, "&")
      .replace(/\u200b/g, "")
      .replace(/\s+/g, " ")
      .trim();
  }

  function addFaqStructuredData(htmlFile) {
    if (!fs.existsSync(htmlFile)) {
      return false;
    }
    const html = fs.readFileSync(htmlFile, "utf8");
    const start = html.search(/<h2[^>]*id="faq"/);
    if (start < 0 || html.includes("\"FAQPage\"")) {
      return false;
    }
    const rest = html.slice(start);
    const end = rest.slice(1).search(/<h2[\s>]|<\/article>|<footer/);
    const section = end < 0 ? rest : rest.slice(0, end + 1);
    const items = [];
    for (const match of section.matchAll(/<p><strong>([\s\S]*?)<\/strong>([\s\S]*?)<\/p>/g)) {
      const question = stripTags(match[1]);
      const answer = stripTags(match[2]);
      if (question.endsWith("?") && answer) {
        items.push({"@type": "Question", name: question, acceptedAnswer: {"@type": "Answer", text: answer}});
      }
    }
    if (items.length === 0) {
      return false;
    }
    const data = JSON.stringify({"@context": "https://schema.org", "@type": "FAQPage", mainEntity: items}).replace(/</g, "\\u003c");
    fs.writeFileSync(htmlFile, html.replace("</head>", `<script type="application/ld+json">${data}</script></head>`));
    return true;
  }

  return {
    name: "llms-txt",

    async allContentLoaded({allContent}) {
      const docsContent = allContent["docusaurus-plugin-content-docs"];
      version = docsContent && docsContent.default ? docsContent.default.loadedVersions[0] : null;
    },

    async postBuild({outDir, siteConfig}) {
      if (!version) {
        return;
      }

      const docsById = new Map(version.docs.map((doc) => [doc.id, doc]));
      const siteUrl = siteConfig.url.replace(/\/$/, "");
      const getPermalink = (doc) => (siteConfig.trailingSlash && !doc.permalink.endsWith("/") ? `${doc.permalink}/` : doc.permalink);
      const formatDoc = (id) => {
        const doc = docsById.get(id);
        if (!doc) {
          return null;
        }
        const description = (doc.description || "").replace(/\s+/g, " ").trim();
        return `- [${doc.title}](${siteUrl}${getPermalink(doc)})${description ? `: ${description}` : ""}`;
      };

      const sections = [];
      const ungrouped = [];
      const orderedIds = [];
      const seen = new Set();
      Object.values(version.sidebars).forEach((sidebar) => {
        sidebar.forEach((item) => {
          const ids = collectDocIds(item, []).filter((id) => !seen.has(id));
          ids.forEach((id) => seen.add(id));
          orderedIds.push(...ids);
          const lines = ids.map(formatDoc).filter(Boolean);
          if (item.type === "category") {
            if (lines.length > 0) {
              sections.push(`## ${item.label}\n\n${lines.join("\n")}`);
            }
          } else {
            ungrouped.push(...lines);
          }
        });
      });
      if (ungrouped.length > 0) {
        sections.push(`## More\n\n${ungrouped.join("\n")}`);
      }

      const links = (options.links || []).map((link) => `- [${link.title}](${link.url})${link.description ? `: ${link.description}` : ""}`);
      if (links.length > 0) {
        sections.push(`## Optional\n\n${links.join("\n")}`);
      }

      const isDefaultLocale = context.i18n.currentLocale === context.i18n.defaultLocale;
      const fullNote = isDefaultLocale ? `The full text of every page is in ${siteUrl}/llms-full.txt.\n\n` : "";
      const content = `# ${options.title}\n\n> ${options.summary}\n\n${fullNote}${sections.join("\n\n")}\n`;
      fs.writeFileSync(path.join(outDir, "llms.txt"), content);

      if (!isDefaultLocale) {
        return;
      }

      const docs = orderedIds.map((id) => docsById.get(id)).filter(Boolean);
      const fullDocs = docs.map((doc) => `## ${doc.title}\n\nURL: ${siteUrl}${getPermalink(doc)}\n\n${readDocText(doc).replace(/\]\(\//g, `](${siteUrl}/`)}`);
      const fullContent = `# ${options.title}\n\n> ${options.summary}\n\nIndex of all pages: ${siteUrl}/llms.txt\n\n${fullDocs.join("\n\n")}\n`;
      fs.writeFileSync(path.join(outDir, "llms-full.txt"), fullContent);

      const baseUrl = siteConfig.baseUrl || "/";
      docs.forEach((doc) => {
        const relative = getPermalink(doc).slice(baseUrl.length);
        const htmlFile = relative.endsWith("/") || relative === "" ? path.join(outDir, relative, "index.html") : path.join(outDir, `${relative}.html`);
        addFaqStructuredData(htmlFile);
      });
    },
  };
};
