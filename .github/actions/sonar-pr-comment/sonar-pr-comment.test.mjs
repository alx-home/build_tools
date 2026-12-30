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
   dashboardPublishMode,
   normalizeSonarQualityGate,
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
