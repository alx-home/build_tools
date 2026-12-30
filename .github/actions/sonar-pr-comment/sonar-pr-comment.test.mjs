/*
 * SPDX-License-Identifier: (GNU General Public License v3.0 only)
 * Copyright © 2026 Alexandre GARCIN
 *
 * This program is free software: you can redistribute it and/or modify it under the terms of the
 * GNU General Public License as published by the Free Software Foundation, version 3.
 *
 * This program is distributed in the hope that it will be useful, but WITHOUT ANY WARRANTY; without
 * even the implied warranty of MERCHANTABILITY or FITNESS FOR A PARTICULAR PURPOSE. See the GNU
 * General Public License for more details.
 *
 * You should have received a copy of the GNU General Public License along with this program. If
 * not, see <https://www.gnu.org/licenses/>.
 */

import assert from "node:assert/strict";
import { test } from "node:test";

import {
   COMMENT_MARKER,
   RAW_DASHBOARD_REF,
   dashboardPublishMode,
   normalizeSonarQualityGate,
   publishRawDashboard,
   qualityGateLines,
   readProjectKey,
   renderComment,
   renderDashboardSvg
} from "./sonar-pr-comment.mjs";

test("renders a collapsed outer list with one collapsed section per file", () => {
   const body = renderComment({
      conclusion: "failure",
      annotations: [
         { path: "src/b.ts", start_line: 12, annotation_level: "failure", message: "Refactor `complex()` *now*" },
         { path: "src/a.ts", start_line: 3, annotation_level: "notice", message: "Use .includes() instead of .some()" },
         { path: "src/b.ts", start_line: 9, annotation_level: "warning", message: "Unexpected continue" }
      ]
   });

   assert.ok(body.startsWith(`${COMMENT_MARKER}\n`));
   assert.match(body, /## SonarQube PR analysis — Quality Gate failed/);
   assert.match(body, /\*\*3 new issues:\*\* ❌ 1 error · ⚠️ 1 warning · ℹ️ 1 notice\./);
   assert.ok(body.includes("<summary>Show 3 issues in 2 files</summary>"));

   const firstFile = body.indexOf("<summary><code>src/a.ts</code> — 1 issue: ℹ️ 1 notice.</summary>");
   const secondFile = body.indexOf("<summary><code>src/b.ts</code> — 2 issues: ❌ 1 error · ⚠️ 1 warning.</summary>");
   assert.ok(firstFile > 0);
   assert.ok(secondFile > firstFile);
   assert.ok(body.includes("- ℹ️ **Notice** · `L3` — Use .includes() instead of .some()"));
   assert.ok(body.includes("- ❌ **Error** · `L12` — Refactor \\`complex()\\` \\*now\\*"));
   assert.ok(body.includes("- ⚠️ **Warning** · `L9` — Unexpected continue"));
   assert.equal(body.match(/<details>/g)?.length, 3);
   assert.equal(body.match(/<\/details>/g)?.length, 3);
   assert.doesNotMatch(body, /<details\s+open/i);
   assert.doesNotMatch(body, /https?:\/\/|sonarqube\./i);
});

test("escapes file paths in HTML summaries", () => {
   const body = renderComment({
      conclusion: "failure",
      annotations: [
         { path: "src/<script>&`file`.ts", start_line: 1, annotation_level: "warning", message: "Finding" }
      ]
   });

   assert.ok(body.includes("<summary><code>src/&lt;script&gt;&amp;`file`.ts</code> — 1 issue: ⚠️ 1 warning.</summary>"));
   assert.doesNotMatch(body, /<script>/);
});

test("renders a passing comment when there are no annotations", () => {
   const body = renderComment({ conclusion: "success", annotations: [] });
   assert.match(body, /Quality Gate passed/);
   assert.match(body, /No new SonarQube issues were reported for this pull request\./);
   assert.match(body, /\*\*0 new issues:\*\*/);
   assert.doesNotMatch(body, /<details>/);
});

test("keeps only complete file sections when the comment is truncated", () => {
   const annotations = Array.from({ length: 100 }, (_, index) => ({
      path: `src/file-${String(index).padStart(3, "0")}.ts`,
      start_line: index + 1,
      annotation_level: "notice",
      message: `Finding number ${index}`
   }));

   const body = renderComment({ annotations, conclusion: "failure", maxLength: 900 });

   assert.ok(body.length <= 900, `comment length ${body.length} exceeded limit`);
   assert.match(body, /<summary>Show 100 issues in 100 files<\/summary>/);
   const footer = body.match(/_Showing the first (\d+) of 100 issues; (\d+) more are available as annotations/);
   assert.ok(footer, "truncated footer is present");
   const shown = Number(footer[1]);
   const omitted = Number(footer[2]);
   assert.ok(shown > 0 && shown < 100);
   assert.equal(shown + omitted, 100);
   assert.equal(body.match(/<details>/g)?.length, shown + 1);
   assert.equal(body.match(/<\/details>/g)?.length, shown + 1);
   assert.match(body, /_\n\n<\/details>\n$/);
   assert.ok(body.indexOf("_Showing the first") > body.indexOf("<details>\n<summary><code>src/file-000.ts</code>"));
   assert.doesNotMatch(body, /https?:\/\/|sonarqube\./i);
});

test("normalizes the nested SonarQube component measures response", () => {
   const qualityGate = normalizeSonarQualityGate({
      measuresResponse: {
         component: {
            key: "alx-home_project",
            measures: [
               { metric: "new_violations", period: { value: "47", bestValue: false } },
               { metric: "pull_request_fixed_issues", value: "642" }
            ]
         },
         metrics: [{ key: "new_violations" }, { key: "pull_request_fixed_issues" }]
      },
      statusResponse: { projectStatus: { status: "ERROR", conditions: [] } }
   });

   assert.deepEqual(qualityGate.measures, {
      new_violations: "47",
      pull_request_fixed_issues: "642"
   });
   const svg = renderDashboardSvg(qualityGate);
   assert.ok(svg.includes(">47<"));
   assert.ok(svg.includes(">642<"));
});

test("renders quality gate metrics including estimated fixed issues", () => {
   const qualityGate = normalizeSonarQualityGate({
      measuresResponse: {
         component: {
            measures: [
               { metric: "new_violations", value: "247" },
               { metric: "new_accepted_issues", value: "0" },
               { metric: "pull_request_fixed_issues", value: "627" },
               { metric: "new_coverage", value: "0.0" },
               { metric: "new_lines_to_cover", value: "3567" },
               { metric: "new_duplicated_lines_density", value: "0.0" },
               { metric: "new_lines", value: "11957" },
               { metric: "new_security_hotspots", value: "0" }
            ]
         }
      },
      statusResponse: {
         projectStatus: {
            status: "ERROR",
            conditions: [
               { metricKey: "new_violations", status: "ERROR", errorThreshold: "0", actualValue: "247" },
               { metricKey: "new_duplicated_lines_density", status: "OK", errorThreshold: "3", actualValue: "0.0" }
            ]
         }
      }
   });

   const rows = qualityGateLines(qualityGate);
   assert.ok(rows.includes("| New issues | **247** | ❌ Required = 0 |"));
   assert.ok(rows.includes("| Accepted issues | **0** | Valid issues that were not fixed |"));
   assert.ok(rows.includes("| Fixed issues | **627** | Estimated issues fixed by this PR |"));
   assert.ok(rows.includes("| Coverage on new code | **0.0%** | On 3,567 new lines to cover |"));
   assert.ok(rows.includes("| Duplications on new code | **0.0%** | On 11,957 new lines · Required ≤ 3% |"));

   const body = renderComment({
      annotations: [],
      conclusion: "failure",
      qualityGate,
      dashboardUrl: "https://example.invalid/pr-374.svg?v=test"
   });
   assert.ok(body.startsWith(`${COMMENT_MARKER}\n## SonarQube PR analysis — Quality Gate failed\n\n![SonarQube quality gate dashboard](https://example.invalid/pr-374.svg?v=test)\n\n| Quality gate metric`));
   assert.ok(body.includes("| Fixed issues | **627** | Estimated issues fixed by this PR |"));
   assert.doesNotMatch(body, /sonarqube\.alex-home\.fr/);
});

test("renders the quality gate dashboard as a standalone SVG", () => {
   const svg = renderDashboardSvg({
      status: "ERROR",
      conditions: [
         { metricKey: "new_violations", status: "ERROR", errorThreshold: "0" },
         { metricKey: "new_coverage", status: "ERROR", errorThreshold: "80" }
      ],
      measures: {
         new_violations: "247",
         new_accepted_issues: "0",
         pull_request_fixed_issues: "627",
         new_coverage: "0.0",
         new_lines_to_cover: "3567",
         new_duplicated_lines_density: "0.0",
         new_lines: "11957",
         new_security_hotspots: "0"
      }
   });
   assert.ok(svg.startsWith("<svg xmlns="));
   assert.match(svg, /role="img"/);
   assert.ok(svg.includes(">Fixed issues \(est\.\)<"));
   assert.ok(svg.includes(">627<"));
   assert.ok(svg.includes(">New issues<"));
   assert.ok(svg.includes(">247<"));
   assert.ok(svg.includes("fill=\"#ff7b72\""));
   assert.ok(svg.includes("Coverage"));
   assert.ok(svg.endsWith("</svg>\n"));
   assert.doesNotMatch(svg, /href=|url\(/);
   assert.ok(svg.includes("fill=\"#56d364\"") || svg.includes("fill=\"#56d364\"/"));
});

test("reads the Sonar project key from sonar-project.properties", () => {
   assert.equal(
      readProjectKey("# comment\nsonar.projectKey=alx-home_build_tools_abc\nsonar.sources=.\n"),
      "alx-home_build_tools_abc"
   );
   assert.throws(() => readProjectKey("sonar.sources=.\n"), /sonar\.projectKey is missing/);
});

test("selects raw hosting unless a GitHub Pages URL or explicit mode is configured", () => {
   assert.equal(dashboardPublishMode({}), "raw");
   assert.equal(dashboardPublishMode({ SONAR_DASHBOARD_PAGE_URL: "https://alx-home.github.io/build_tools/sonar" }), "pages");
   assert.equal(dashboardPublishMode({ SONAR_DASHBOARD_MODE: "off", SONAR_DASHBOARD_PAGE_URL: "https://example.invalid" }), "off");
});

function apiError(status) {
   const error = new Error(`GitHub API failed with HTTP ${status}`);
   error.status = status;
   return error;
}

test("publishes raw dashboards to the custom ref with a commit-pinned URL", async () => {
   const calls = [];
   const commitSha = "0123456789abcdef0123456789abcdef01234567";
   const request = async (url, options = {}) => {
      calls.push({ url, method: options.method ?? "GET", body: options.body });
      if (url.endsWith("/git/ref/sonar-dashboard/artifacts")) {
         throw apiError(404);
      }
      if (url.endsWith("/git/blobs")) {
         return { data: { sha: "blob-sha" } };
      }
      if (url.endsWith("/git/trees")) {
         return { data: { sha: "tree-sha" } };
      }
      if (url.endsWith("/git/commits")) {
         return { data: { sha: commitSha } };
      }
      if (url.endsWith("/git/refs")) {
         return { data: { ref: RAW_DASHBOARD_REF, object: { sha: commitSha } } };
      }
      throw new Error(`Unexpected request: ${options.method ?? "GET"} ${url}`);
   };

   const url = await publishRawDashboard({
      repo: "alx-home/build_tools",
      token: "token",
      prNumber: 42,
      svg: "<svg/>",
      version: "0123456789ab-123",
      request
   });

   const path = ".github/sonar-dashboards/pr-42-0123456789ab-123.svg";
   assert.equal(url, `https://raw.githubusercontent.com/alx-home/build_tools/${commitSha}/${path}`);
   assert.equal(RAW_DASHBOARD_REF, "refs/sonar-dashboard/artifacts");
   const refCreate = calls.find(call => call.method === "POST" && call.url.endsWith("/git/refs"));
   assert.deepEqual(refCreate.body, { ref: RAW_DASHBOARD_REF, sha: commitSha });
   assert.ok(calls.every(call => !call.url.includes("refs/heads") && !call.url.includes("refs/tags") && !call.url.includes("/contents/")));
   assert.ok(calls.every(call => !JSON.stringify(call.body ?? {}).includes("refs/heads")));
   assert.ok(calls.every(call => !JSON.stringify(call.body ?? {}).includes("refs/tags")));
});

test("prunes stale dashboards for the same PR while retaining commit history", async () => {
   const calls = [];
   const parentSha = "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
   const commitSha = "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb";
   const request = async (url, options = {}) => {
      calls.push({ url, method: options.method ?? "GET", body: options.body });
      if (url.endsWith("/git/ref/sonar-dashboard/artifacts")) {
         return { data: { ref: RAW_DASHBOARD_REF, object: { sha: parentSha } } };
      }
      if (url.endsWith(`/git/commits/${parentSha}`)) {
         return { data: { sha: parentSha, tree: { sha: "parent-tree" } } };
      }
      if (url.endsWith("/git/trees/parent-tree?recursive=1")) {
         return {
            data: {
               tree: [
                  { path: ".github/sonar-dashboards/pr-41-old.svg", type: "blob" },
                  { path: ".github/sonar-dashboards/pr-42-old.svg", type: "blob" },
                  { path: ".github/sonar-dashboards/pr-42-current.svg", type: "blob" },
                  { path: ".github/sonar-dashboards/pr-420-old.svg", type: "blob" }
               ]
            }
         };
      }
      if (url.endsWith("/git/blobs")) {
         return { data: { sha: "blob-sha" } };
      }
      if (url.endsWith("/git/trees")) {
         return { data: { sha: "new-tree" } };
      }
      if (url.endsWith("/git/commits")) {
         return { data: { sha: commitSha } };
      }
      if (url.endsWith("/git/refs/sonar-dashboard/artifacts")) {
         return { data: { ref: RAW_DASHBOARD_REF, object: { sha: commitSha } } };
      }
      throw new Error(`Unexpected request: ${options.method ?? "GET"} ${url}`);
   };

   const url = await publishRawDashboard({
      repo: "alx-home/build_tools",
      token: "token",
      prNumber: 42,
      svg: "<svg/>",
      version: "current",
      request
   });

   const path = ".github/sonar-dashboards/pr-42-current.svg";
   assert.equal(url, `https://raw.githubusercontent.com/alx-home/build_tools/${commitSha}/${path}`);
   const treeCreate = calls.find(call => call.method === "POST" && call.url.endsWith("/git/trees"));
   assert.equal(treeCreate.body.base_tree, "parent-tree");
   assert.deepEqual(treeCreate.body.tree, [
      { path: ".github/sonar-dashboards/pr-42-old.svg", mode: "100644", type: "blob", sha: null },
      { path, mode: "100644", type: "blob", sha: "blob-sha" }
   ]);
   const commitCreate = calls.find(call => call.method === "POST" && call.url.endsWith("/git/commits"));
   assert.deepEqual(commitCreate.body.parents, [parentSha]);
   const refUpdate = calls.find(call => call.method === "PATCH");
   assert.equal(refUpdate.url, "https://api.github.com/repos/alx-home/build_tools/git/refs/sonar-dashboard/artifacts");
   assert.deepEqual(refUpdate.body, { sha: commitSha, force: false });
   assert.ok(calls.every(call => !call.url.includes("refs/heads") && !call.url.includes("refs/tags") && !call.url.includes("/contents/")));
});

test("retries raw dashboard publication after a custom ref update conflict", async () => {
   const calls = [];
   const firstParent = "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
   const secondParent = "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb";
   const commitSha = "cccccccccccccccccccccccccccccccccccccccc";
   let currentParent = firstParent;
   let patches = 0;
   const request = async (url, options = {}) => {
      calls.push({ url, method: options.method ?? "GET", body: options.body });
      if (url.endsWith("/git/ref/sonar-dashboard/artifacts")) {
         return { data: { ref: RAW_DASHBOARD_REF, object: { sha: currentParent } } };
      }
      if (url.endsWith(`/git/commits/${firstParent}`)) {
         return { data: { sha: firstParent, tree: { sha: "first-tree" } } };
      }
      if (url.endsWith(`/git/commits/${secondParent}`)) {
         return { data: { sha: secondParent, tree: { sha: "second-tree" } } };
      }
      if (url.includes("/git/trees/")) {
         return { data: { tree: [] } };
      }
      if (url.endsWith("/git/blobs")) {
         return { data: { sha: "blob-sha" } };
      }
      if (url.endsWith("/git/trees")) {
         return { data: { sha: `tree-${patches}` } };
      }
      if (url.endsWith("/git/commits")) {
         return { data: { sha: commitSha } };
      }
      if (url.endsWith("/git/refs/sonar-dashboard/artifacts")) {
         patches += 1;
         if (patches === 1) {
            currentParent = secondParent;
            throw apiError(409);
         }
         return { data: { ref: RAW_DASHBOARD_REF, object: { sha: commitSha } } };
      }
      throw new Error(`Unexpected request: ${options.method ?? "GET"} ${url}`);
   };

   const url = await publishRawDashboard({
      repo: "alx-home/build_tools",
      token: "token",
      prNumber: 42,
      svg: "<svg/>",
      version: "conflict",
      request
   });

   assert.equal(patches, 2);
   assert.equal(
      url,
      `https://raw.githubusercontent.com/alx-home/build_tools/${commitSha}/.github/sonar-dashboards/pr-42-conflict.svg`
   );
   const commitBodies = calls.filter(call => call.method === "POST" && call.url.endsWith("/git/commits")).map(call => call.body);
   assert.deepEqual(commitBodies.map(body => body.parents), [[firstParent], [secondParent]]);
   assert.ok(calls.every(call => !call.url.includes("refs/heads") && !call.url.includes("refs/tags") && !call.url.includes("/contents/")));
});
