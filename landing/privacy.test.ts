import { describe, expect, it } from "vitest";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { JSDOM } from "jsdom";

// Issue #142 — the privacy policy page (landing/privacy.html).
//
// The public interface under test is `landing/privacy.html` exactly as
// Cloudflare Pages will serve it (Pages root = landing/, no build step) —
// the same disk-read pattern as index.test.ts. The Microsoft Store listing
// links this URL, so the page's stability rules are load-bearing:
//
// Assumptions encoded here (stated before RED):
//  - One URL serves BOTH languages (issue AC: "URL renders both language
//    versions"): the English document renders by default, the Polish one is
//    present in the same HTML behind the toggle; without JS both render
//    stacked (the `hidden` attribute is only flipped by the script).
//  - SEO.md page rules: unique title (50–60 chars), meta description,
//    canonical URL, the three Open Graph tags. og:image reuses the brand
//    fallback (the page has no image of its own).
//  - The page's own claim — "makes no third-party requests at all" — is
//    enforced here as ZERO external scripts, images and stylesheet links.
//    The same claim's other half (no browser storage) is enforced by the
//    toggle test: the language choice must NOT persist.
//  - The controller identity (Crystal Platforms, Poland) and the contact
//    route (crystalstudio200@gmail.com) appear in both languages — the
//    policy is void without a reachable controller.
//  - The standing landing rule (Adam, 2026-09-16) extends here: the word
//    "telemetry" stays off the page entirely.
//  - Boundary: intentionally NOT tested — the real Cloudflare deployment,
//    GoatCounter's actual behavior, and the visual rendering (HITL by Adam;
//    landing changes are shown to him BEFORE any push, standing rule
//    2026-09-30).

const here = path.dirname(fileURLToPath(import.meta.url));
const html = fs.readFileSync(path.join(here, "privacy.html"), "utf8");

const parse = (): Document => new DOMParser().parseFromString(html, "text/html");

const indexHtml = fs.readFileSync(path.join(here, "index.html"), "utf8");

// The page with its inline script executed, for the toggle behavior.
const pageWithScripts = (): Document =>
    new JSDOM(html, {
        runScripts: "dangerously",
        url: "https://umux.pages.dev/privacy.html",
    }).window.document;

describe("umux privacy policy page (Issue #142)", () => {
    it("carries unique, page-specific SEO metadata (SEO.md rules)", () => {
        // Title 50–60 chars per SEO.md, a dedicated description (never the
        // homepage's), canonical to the stable URL the Store listing links.
        const doc = parse();
        const title = doc.querySelector("title")?.textContent ?? "";
        expect(title).toMatch(/privacy/i);
        expect(title).toMatch(/umux/i);
        expect(
            title.length,
            `title should be 50-60 characters, got ${title.length}: "${title}"`,
        ).toBeGreaterThanOrEqual(50);
        const description =
            doc.querySelector('meta[name="description"]')?.getAttribute("content") ?? "";
        expect(description.length, "meta description should be 150-160 characters").toBeGreaterThanOrEqual(
            150,
        );
        expect(description.length).toBeLessThanOrEqual(160);
        expect(
            doc.querySelector('link[rel="canonical"]')?.getAttribute("href"),
        ).toBe("https://umux.pages.dev/privacy.html");
        // The three OG tags are the whole share card (SEO.md).
        expect(doc.querySelector('meta[property="og:title"]')?.getAttribute("content")).toMatch(
            /privacy/i,
        );
        expect(
            doc.querySelector('meta[property="og:description"]')?.getAttribute("content"),
        ).toBeTruthy();
        expect(doc.querySelector('meta[property="og:image"]')?.getAttribute("content")).toBe(
            "https://umux.pages.dev/assets/og.jpg",
        );
        expect(doc.querySelector('meta[name="twitter:card"]')?.getAttribute("content")).toBe(
            "summary_large_image",
        );
    });

    it("renders both language versions on one URL", () => {
        // The AC: "URL renders both language versions". English first (the
        // site's language), Polish behind it — both present in the served
        // HTML, marked with their own lang attributes.
        const doc = parse();
        const en = doc.querySelector("#doc-en");
        const pl = doc.querySelector("#doc-pl");
        expect(en, "English document missing").toBeTruthy();
        expect(pl, "Polish document missing").toBeTruthy();
        expect(en?.getAttribute("lang")).toBe("en");
        expect(pl?.getAttribute("lang")).toBe("pl");
        const enText = en?.textContent ?? "";
        const plText = pl?.textContent ?? "";
        // Each language mirrors the full structure: who we are, the app
        // table, the website table, rights, transfers, contact.
        for (const section of [
            /short version/i,
            /who is responsible/i,
            /what the umux app processes/i,
            /what this website processes/i,
            /your rights/i,
            /international transfers|sharing and international/i,
            /contact/i,
        ]) {
            expect(enText, `EN section missing: ${section}`).toMatch(section);
        }
        for (const section of [
            /W skrócie/,
            /Kto jest odpowiedzialny/,
            /Co przetwarza aplikacja/,
            /Co przetwarza ta strona/,
            /Twoje prawa/,
            /Kontakt/,
        ]) {
            expect(plText, `PL section missing: ${section}`).toMatch(section);
        }
    });

    it("toggles between the languages and back, EN by default", () => {
        // The site's language (EN) renders first; one click swaps to PL and
        // the html lang attribute follows (assistive tech must know).
        const doc = pageWithScripts();
        const enBtn = doc.querySelector("#btn-en");
        const plBtn = doc.querySelector("#btn-pl");
        expect(enBtn?.getAttribute("aria-pressed")).toBe("true");
        expect(doc.querySelector("#doc-en")?.hidden).toBe(false);
        expect(doc.querySelector("#doc-pl")?.hidden).toBe(true);

        plBtn!.click();
        expect(doc.querySelector("#doc-en")?.hidden).toBe(true);
        expect(doc.querySelector("#doc-pl")?.hidden).toBe(false);
        expect(plBtn?.getAttribute("aria-pressed")).toBe("true");
        expect(doc.documentElement.getAttribute("lang")).toBe("pl");

        enBtn!.click();
        expect(doc.querySelector("#doc-pl")?.hidden).toBe(true);
        expect(doc.documentElement.getAttribute("lang")).toBe("en");
    });

    it("keeps the language choice stateless — no cookie, no storage", () => {
        // The policy claims zero browser storage; the page must not undercut
        // its own text. The toggle script may not CALL the storage or
        // cookie APIs (usage-shaped match, so even a comment naming the API
        // cannot satisfy the bad case).
        const script = [...(parse().querySelectorAll("script") ?? [])]
            .map((s) => s.textContent ?? "")
            .join("\n");
        expect(script).not.toMatch(
            /localStorage\.(get|set|remove)Item|sessionStorage\.(get|set|remove)Item|document\.cookie\s*=/,
        );
    });

    it("makes no third-party requests at all", () => {
        // The page's own text promises this ("makes no third-party requests
        // at all") — the claim is enforced as structure: no external script,
        // stylesheet or image. The favicon and the logo are same-origin
        // assets served by the same Pages domain.
        const doc = parse();
        expect(
            [...doc.querySelectorAll("script[src]")],
            "no external script may load",
        ).toHaveLength(0);
        for (const img of [...doc.querySelectorAll("img")]) {
            const src = img.getAttribute("src") ?? "";
            expect(src.startsWith("http"), `external image: ${src}`).toBe(false);
        }
        for (const link of [...doc.querySelectorAll("link")]) {
            const href = link.getAttribute("href") ?? "";
            if (link.getAttribute("rel") === "canonical") continue;
            expect(href.startsWith("http"), `external link element: ${href}`).toBe(false);
        }
    });

    it("names the controller and a working contact route in both languages", () => {
        // LEGAL.md §1: a policy without a reachable controller is void. The
        // PO provided the route (crystalstudio200@gmail.com, 2026-12-10); it
        // must appear in EN and PL, as a mailto a human can click.
        const doc = parse();
        const mailtos = [...doc.querySelectorAll('a[href="mailto:crystalstudio200@gmail.com"]')];
        expect(mailtos.length, "the contact route must appear in both languages").toBeGreaterThanOrEqual(4);
        for (const lang of ["#doc-en", "#doc-pl"]) {
            const text = doc.querySelector(lang)?.textContent ?? "";
            expect(text, `${lang} must name the publisher`).toMatch(/Crystal Platforms/);
            expect(text, `${lang} must carry the contact email`).toMatch(
                /crystalstudio200@gmail\.com/,
            );
            expect(text, `${lang} must state where the publisher is based`).toMatch(
                /Poland|Polsce/,
            );
        }
    });

    it("discloses exactly what the app and the site do — no more, no less", () => {
        // The policy's substance mirrors the inventory (plans/umux-142-privacy-inventory.md):
        // the two automatic app requests (CounterAPI launch count, GitHub
        // update check), the local-only categories, and the site's three
        // request sources (Cloudflare, GoatCounter, shields.io/GitHub
        // badges). Every claim traces to real behavior (LEGAL.md hard rule 1).
        const text = (parse().body?.textContent ?? "").toLowerCase();
        expect(text).toMatch(/counterapi/);
        expect(text).toMatch(/github/);
        expect(text).toMatch(/cloudflare/);
        expect(text).toMatch(/goatcounter/);
        expect(text).toMatch(/shields\.io/);
        expect(text).toMatch(/local-first/);
        expect(text).toMatch(/ip address/);
        // The effective date is pinned (a policy without one is unversioned).
        expect(text).toMatch(/10 december 2026|10 grudnia 2026/);
    });

    it("stays off the no-telemetry topic per the standing rule", () => {
        // Adam, 2026-09-16, extended over the new page: the word stays off
        // the landing entirely — no claims in either direction. The policy
        // describes the two requests factually without the label.
        expect(html.toLowerCase()).not.toContain("telemetry");
    });

    it("is linked from the landing footer and listed in the sitemap", () => {
        // Issue ACs: footer link + SEO.md sitemap rule (regenerated when a
        // route lands).
        const index = new DOMParser().parseFromString(indexHtml, "text/html");
        const footerLinks = [...index.querySelectorAll("footer a")].map((a) =>
            a.getAttribute("href"),
        );
        expect(
            footerLinks.some((h) => h === "/privacy.html" || h?.endsWith("privacy.html")),
            "the landing footer must link the privacy policy",
        ).toBe(true);

        const sitemap = fs.readFileSync(path.join(here, "sitemap.xml"), "utf8");
        expect(sitemap).toContain("https://umux.pages.dev/privacy.html");
        expect(sitemap).toContain("https://umux.pages.dev/");
        const robots = fs.readFileSync(path.join(here, "robots.txt"), "utf8");
        expect(robots).toContain("Sitemap: https://umux.pages.dev/sitemap.xml");
    });
});
