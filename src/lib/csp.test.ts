import { describe, expect, it } from "vitest";
import viteConfig from "../../vite.config";
import { contentSecurityPolicy } from "./csp";

const directives = (policy: string) =>
  Object.fromEntries(
    policy.split("; ").map((d) => {
      const [name, ...values] = d.split(" ");
      return [name, values];
    })
  );

describe("contentSecurityPolicy", () => {
  it.each(["build", "dev"] as const)("lets the %s page connect only to itself and the two APIs", (mode) => {
    expect(directives(contentSecurityPolicy(mode))["connect-src"]).toEqual([
      "'self'",
      "https://api.anthropic.com",
      "https://api.voyageai.com",
    ]);
  });

  it.each(["build", "dev"] as const)("lets the %s page load images and fonts only from itself or data:", (mode) => {
    const d = directives(contentSecurityPolicy(mode));
    expect(d["img-src"]).toEqual(["'self'", "data:"]);
    expect(d["font-src"]).toEqual(["'self'", "data:"]);
    expect(d["media-src"]).toEqual(["'none'"]);
    expect(d["object-src"]).toEqual(["'none'"]);
    expect(d["frame-src"]).toEqual(["'none'"]);
  });

  it("denies by default in the build and allows no inline script", () => {
    const d = directives(contentSecurityPolicy("build"));
    expect(d["default-src"]).toEqual(["'none'"]);
    expect(d["script-src"]).toEqual(["'self'", "'unsafe-eval'"]);
    expect(d["base-uri"]).toEqual(["'none'"]);
    expect(d["form-action"]).toEqual(["'none'"]);
  });

  it("lets the build load styles, workers and a manifest only from itself", () => {
    const d = directives(contentSecurityPolicy("build"));
    expect(d["style-src"]).toEqual(["'self'", "'unsafe-inline'"]);
    expect(d["worker-src"]).toEqual(["'self'"]);
    expect(d["manifest-src"]).toEqual(["'self'"]);
  });

  it("uses only known sources: no scheme-wide or wildcard source in any directive", () => {
    const allowed = new Set([
      "'self'",
      "'none'",
      "'unsafe-eval'",
      "'unsafe-inline'",
      "data:",
      "https://api.anthropic.com",
      "https://api.voyageai.com",
    ]);
    for (const mode of ["build", "dev"] as const) {
      const sources = Object.values(directives(contentSecurityPolicy(mode))).flat();
      expect(sources.filter((source) => !allowed.has(source))).toEqual([]);
    }
    expect(directives(contentSecurityPolicy("build"))["script-src"]).not.toContain("'unsafe-inline'");
    expect(directives(contentSecurityPolicy("build"))["style-src"]).not.toContain("data:");
  });

  it("leaves scripts and styles alone in dev, where Vite needs inline ones", () => {
    const d = directives(contentSecurityPolicy("dev"));
    expect(d["default-src"]).toBeUndefined();
    expect(d["script-src"]).toBeUndefined();
    expect(d["style-src"]).toBeUndefined();
  });

  it("names no wildcard and no other host in either mode", () => {
    for (const mode of ["build", "dev"] as const) {
      const hosts = contentSecurityPolicy(mode).match(/[^\s;]*(?:\*|:\/\/)[^\s;]*/g);
      expect(hosts).toEqual(["https://api.anthropic.com", "https://api.voyageai.com"]);
    }
  });
});

describe("the Vite plugin", () => {
  const plugin = (viteConfig.plugins ?? [])
    .flat()
    .find((p) => p && typeof p === "object" && "name" in p && p.name === "symvene:content-security-policy") as unknown as {
    apply?: unknown;
    transformIndexHtml: (html: string, ctx: { server?: object }) => { tag: string; attrs: Record<string, string>; injectTo: string }[];
  };

  it("puts the build policy first in <head> of the built page", () => {
    expect(plugin.apply).toBeUndefined();
    expect(plugin.transformIndexHtml("", {})).toEqual([
      {
        tag: "meta",
        attrs: { "http-equiv": "Content-Security-Policy", content: contentSecurityPolicy("build") },
        injectTo: "head-prepend",
      },
    ]);
  });

  it("gives the dev server the dev policy", () => {
    const [tag] = plugin.transformIndexHtml("", { server: {} });
    expect(tag.attrs.content).toBe(contentSecurityPolicy("dev"));
    expect(tag.injectTo).toBe("head-prepend");
  });
});
