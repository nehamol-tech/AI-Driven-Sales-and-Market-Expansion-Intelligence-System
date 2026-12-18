import { describe, expect, it } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { AIStatusNotice } from "@/components/layout/ai-status-notice";

describe("AIStatusNotice", () => {
  it("says plainly that external AI is disabled and answers are rule-based when sharing is not approved", () => {
    const html = renderToStaticMarkup(
      <AIStatusNotice
        status={{ configured: false, provider: null, reason: "external AI is disabled: sending business data to an external AI provider has not been approved", externalDataApproved: false }}
      />,
    );
    expect(html).toContain("External AI is disabled");
    expect(html).toContain("no customer names, sales figures or other business data are sent to any AI provider");
    expect(html).toContain("rule-based");
    expect(html).toContain("No AI-generated text is shown");
  });

  it("when sharing is approved but no model is connected, says AI is not connected and why", () => {
    const html = renderToStaticMarkup(
      <AIStatusNotice status={{ configured: false, provider: null, reason: "AI_PROVIDER is anthropic but ANTHROPIC_API_KEY is not set", externalDataApproved: true }} />,
    );
    expect(html).toContain("AI is not connected");
    expect(html).toContain("ANTHROPIC_API_KEY is not set");
    expect(html).not.toContain("External AI is disabled");
  });

  it("shows nothing when a real model is connected (and approved) or the status is unknown", () => {
    expect(renderToStaticMarkup(<AIStatusNotice status={{ configured: true, provider: "anthropic", reason: null, externalDataApproved: true }} />)).toBe("");
    expect(renderToStaticMarkup(<AIStatusNotice status={undefined} />)).toBe("");
  });
});
