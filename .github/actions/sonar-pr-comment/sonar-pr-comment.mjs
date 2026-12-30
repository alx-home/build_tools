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

/**
 * Publish the SonarQube pull-request findings as a single sticky GitHub comment.
 *
 * The SonarQube Community Branch Plugin exposes every finding as a GitHub check-run annotation.
 * This script reads those annotations with the workflow token and renders them by file, severity
 * and line. It never reads or prints the SonarQube server URL and never links to it.
 *
 * When SONAR_HOST_URL, SONAR_TOKEN and SONAR_PROJECT_KEY are provided, the quality gate metrics
 * (including fixed issues) are read from the SonarQube Web API. They are rendered as Markdown only;
 * the server URL is never written to the comment.
 *
 * Environment: GITHUB_TOKEN, GITHUB_REPOSITORY, PR_NUMBER, HEAD_SHA, optionally SONAR_HOST_URL,
 * SONAR_TOKEN, SONAR_PROJECT_KEY, SONAR_CERT_PWD and SONAR_CERT_PATH.
 */

import { existsSync, readFileSync } from "node:fs";
import { request as httpRequest } from "node:http";
import { request as httpsRequest } from "node:https";
import { pathToFileURL } from "node:url";

export const COMMENT_MARKER = "<!-- sonar-pr-issue-list -->";
export const SONAR_CHECK_NAME = "SonarQube Code Analysis";
export const MAX_COMMENT_LENGTH = 60000;

const SEVERITY_ORDER = { failure: 0, warning: 1, notice: 2 };
const SEVERITY_LABELS = { failure: "Error", warning: "Warning", notice: "Notice" };
const SEVERITY_ICONS = { failure: "❌", warning: "⚠️", notice: "ℹ️" };
const API_VERSION = "2022-11-28";
const PER_PAGE = 100;
const MAX_ERROR_DETAIL_LENGTH = 500;
const DEFAULT_ATTEMPTS = 10;
const DEFAULT_DELAY_MS = 3000;
const TRUNCATION_RESERVE = 260;
const FILE_HEADING_PREFIX = "### ";
const DETAILS_OPEN = "<details>";
const DETAILS_CLOSE = "</details>";
const UNKNOWN_FILE = "(unknown file)";
const SONAR_API_TIMEOUT_MS = 15000;
const SONAR_METRIC_KEYS = [
   "new_violations",
   "new_accepted_issues",
   "pull_request_fixed_issues",
   "new_coverage",
   "new_lines_to_cover",
   "new_duplicated_lines_density",
   "new_lines",
   "new_security_hotspots"
];
const INTEGER_FORMAT = new Intl.NumberFormat("en-US");
const DASHBOARD_WIDTH = 880;
const DASHBOARD_PADDING = 20;
const DASHBOARD_GAP = 16;
const DASHBOARD_COLUMNS = 3;
const DASHBOARD_CARD_WIDTH = 264;
const DASHBOARD_CARD_HEIGHT = 96;
const DASHBOARD_RADIUS = 12;
const DASHBOARD_TITLE_SIZE = 12;
const DASHBOARD_VALUE_SIZE = 28;
const DASHBOARD_DETAIL_SIZE = 12;
const DASHBOARD_TITLE_OFFSET = 26;
const DASHBOARD_VALUE_OFFSET = 59;
const DASHBOARD_DETAIL_OFFSET = 80;
const DASHBOARD_ACCENT_WIDTH = 4;
const DASHBOARD_TEXT_INSET = 16;
const DASHBOARD_BORDER = 2;
const DASHBOARD_SVG_NS = "http://www.w3.org/2000/svg";
const DASHBOARD_ACCENT_RADIUS = 2;
const DASHBOARD_INNER_OFFSET = 1;
const DASHBOARD_BORDER_STROKE = 2;
const HTTP_STATUS_OK_MIN = 200;
const HTTP_STATUS_OK_MAX = 300;
const HTTP_STATUS_NOT_FOUND = 404;
const HTTP_STATUS_CONFLICT = 409;
const HTTP_STATUS_UNPROCESSABLE_ENTITY = 422;
const DASHBOARD_VERSION_HASH_LENGTH = 12;
export const RAW_DASHBOARD_REF = "refs/sonar-dashboard/artifacts";
const RAW_DASHBOARD_REF_NAME = "sonar-dashboard/artifacts";
const RAW_DASHBOARD_DIRECTORY = ".github/sonar-dashboards";
const RAW_DASHBOARD_MAX_ATTEMPTS = 5;
const SVG_COLORS = {
   background: "#161b22",
   border: "#30363d",
   title: "#8b949e",
   text: "#f0f6ff",
   detail: "#8b949e",
   error: "#ff7b72",
   ok: "#56d364",
   neutral: "#8b949e"
};

function severityRank(level) {
   return SEVERITY_ORDER[level] ?? SEVERITY_ORDER.notice;
}

function severityLabel(level) {
   return SEVERITY_LABELS[level] ?? "Notice";
}

function severityIcon(level) {
   return SEVERITY_ICONS[level] ?? SEVERITY_ICONS.notice;
}

function pluralize(count, singular) {
   if (count === 1) {
      return `${count} ${singular}`;
   }
   return `${count} ${singular}s`;
}

function annotationLine(annotation) {
   return annotation.start_line ?? annotation.end_line ?? annotation.line ?? 0;
}

/** Escape text so Sonar messages cannot alter the comment's Markdown structure. */
export function escapeMarkdown(text) {
   return String(text ?? "")
      .replaceAll(/[\r\n]+/g, " ")
      .replaceAll("\\", "\\\\")
      .replaceAll(/([`*_[\]<>])/g, String.raw`\$1`)
      .trim();
}

function escapeHtml(text) {
   return String(text ?? "")
      .replaceAll("&", "&amp;")
      .replaceAll("<", "&lt;")
      .replaceAll(">", "&gt;")
      .replaceAll('"', "&quot;");
}

export function sortAnnotations(annotations) {
   return [...annotations].sort((left, right) => {
      const pathOrder = String(left.path ?? "").localeCompare(String(right.path ?? ""));
      if (pathOrder !== 0) {
         return pathOrder;
      }

      const rankOrder = severityRank(left.annotation_level) - severityRank(right.annotation_level);
      if (rankOrder !== 0) {
         return rankOrder;
      }

      const lineOrder = annotationLine(left) - annotationLine(right);
      if (lineOrder !== 0) {
         return lineOrder;
      }

      return String(left.message ?? "").localeCompare(String(right.message ?? ""));
   });
}

function severityCounts(annotations) {
   const counts = { failure: 0, warning: 0, notice: 0 };
   for (const annotation of annotations) {
      if (Object.hasOwn(counts, annotation.annotation_level)) {
         counts[annotation.annotation_level] += 1;
      } else {
         counts.notice += 1;
      }
   }
   return counts;
}

function severityBreakdown(counts) {
   return [
      `${SEVERITY_ICONS.failure} ${pluralize(counts.failure, "error")}`,
      `${SEVERITY_ICONS.warning} ${pluralize(counts.warning, "warning")}`,
      `${SEVERITY_ICONS.notice} ${pluralize(counts.notice, "notice")}`
   ].join(" · ");
}

function summaryLine(annotations) {
   const issueCount = pluralize(annotations.length, "new issue");
   return `**${issueCount}:** ${severityBreakdown(severityCounts(annotations))}.`;
}

function titleLine(conclusion) {
   if (conclusion === "success") {
      return "## SonarQube PR analysis — Quality Gate passed";
   }
   return "## SonarQube PR analysis — Quality Gate failed";
}

function detailsSummary(count, files) {
   // A <details> block without an open attribute is collapsed by default on GitHub.
   return `<summary>Show ${pluralize(count, "issue")} in ${pluralize(files, "file")}</summary>`;
}

function groupByPath(sorted) {
   const groups = new Map();
   for (const annotation of sorted) {
      const path = String(annotation.path ?? UNKNOWN_FILE);
      if (!groups.has(path)) {
         groups.set(path, []);
      }
      groups.get(path).push(annotation);
   }
   return groups;
}

function issueLine(annotation) {
   const line = annotationLine(annotation);
   let location = "";
   if (line > 0) {
      location = ` · \`L${line}\``;
   }
   const message = escapeMarkdown(annotation.message);
   const level = annotation.annotation_level;
   return `- ${severityIcon(level)} **${severityLabel(level)}**${location} — ${message}`;
}

function reportedSeverityBreakdown(counts) {
   const parts = [];
   if (counts.failure > 0) {
      parts.push(`${SEVERITY_ICONS.failure} ${pluralize(counts.failure, "error")}`);
   }
   if (counts.warning > 0) {
      parts.push(`${SEVERITY_ICONS.warning} ${pluralize(counts.warning, "warning")}`);
   }
   if (counts.notice > 0) {
      parts.push(`${SEVERITY_ICONS.notice} ${pluralize(counts.notice, "notice")}`);
   }
   return parts.join(" · ");
}

function fileBlock(path, annotations) {
   const breakdown = reportedSeverityBreakdown(severityCounts(annotations));
   const summary = `${pluralize(annotations.length, "issue")}: ${breakdown}.`;
   const lines = [
      DETAILS_OPEN,
      `<summary><code>${escapeHtml(path)}</code> — ${summary}</summary>`,
      "",
      ...annotations.map(issueLine),
      "",
      DETAILS_CLOSE
   ];
   return lines.join("\n");
}

function buildDocument({ header, total, fileBlocks, shown, omitted }) {
   const lines = [...header, DETAILS_OPEN, detailsSummary(total, fileBlocks.length), ""];
   let body = `${lines.join("\n")}\n`;
   if (shown.length > 0) {
      body += `${shown.join("\n\n")}\n\n`;
   }
   if (omitted > 0) {
      body += `_Showing the first ${total - omitted} of ${total} issues; ${omitted} more are available as annotations on the SonarQube Code Analysis check._\n\n`;
   }
   return `${body}${DETAILS_CLOSE}\n`;
}

function fitFileBlocks({ header, total, fileBlocks, maxLength }) {
   const kept = [...fileBlocks];
   let shownCount = fileBlocks.reduce((count, block) => count + block.annotations.length, 0);
   let body = buildDocument({ header, total, fileBlocks, shown: kept.map(block => block.text), omitted: 0 });
   while (kept.length > 0 && body.length > maxLength) {
      const removed = kept.pop();
      shownCount -= removed.annotations.length;
      body = buildDocument({
         header,
         total,
         fileBlocks,
         shown: kept.map(block => block.text),
         omitted: total - shownCount
      });
   }
   return body;
}

/**
 * Render check-run annotations as one Markdown comment.
 *
 * @param {{annotations: object[], conclusion?: string, maxLength?: number, qualityGate?: object, dashboardUrl?: string}} input
 * @returns {string}
 */
export function renderComment({ annotations, conclusion = "failure", maxLength = MAX_COMMENT_LENGTH, qualityGate = null, dashboardUrl = null }) {
   const sorted = sortAnnotations(annotations);
   const header = [
      COMMENT_MARKER,
      titleLine(conclusion),
      ""
   ];
   if (dashboardUrl) {
      header.push(`![SonarQube quality gate dashboard](${dashboardUrl})`, "");
   }
   const dashboard = qualityGateLines(qualityGate);
   if (dashboard.length > 0) {
      header.push(...dashboard, "");
   }
   header.push(summaryLine(sorted), "");

   if (sorted.length === 0) {
      let message = "No new SonarQube issues were reported as annotations for this pull request.";
      if (conclusion === "success") {
         message = "No new SonarQube issues were reported for this pull request.";
      }
      header.push(message);
      return `${header.join("\n")}\n`;
   }

   const groups = groupByPath(sorted);
   const fileBlocks = [...groups.entries()].map(([path, items]) => {
      const text = fileBlock(path, items);
      return { annotations: items, text };
   });
   const full = buildDocument({
      header,
      fileBlocks,
      total: sorted.length,
      shown: fileBlocks.map(block => block.text),
      omitted: 0
   });
   if (full.length <= maxLength) {
      return full;
   }
   return fitFileBlocks({ header, fileBlocks, maxLength, total: sorted.length });
}

function formatCount(value) {
   const number = Number(value);
   if (!Number.isFinite(number)) {
      return null;
   }
   return INTEGER_FORMAT.format(number);
}

function formatPercent(value) {
   const number = Number(value);
   if (!Number.isFinite(number)) {
      return null;
   }
   return `${number.toFixed(1)}%`;
}

function formatThreshold(condition) {
   if (condition?.errorThreshold === undefined || condition.errorThreshold === null) {
      return "";
   }
   if (condition.metricKey === "new_violations") {
      return `Required = ${condition.errorThreshold}`;
   }
   if (condition.metricKey === "new_duplicated_lines_density") {
      return `Required ≤ ${condition.errorThreshold}%`;
   }
   if (condition.metricKey === "new_coverage") {
      return `Required ≥ ${condition.errorThreshold}%`;
   }
   return "";
}

function conditionNote(condition, ...notes) {
   const threshold = formatThreshold(condition);
   if (threshold) {
      notes.push(threshold);
   }
   if (!notes.length) {
      return "";
   }
   let note = notes.join(" · ");
   if (condition?.status === "ERROR") {
      note = `❌ ${note}`;
   }
   return note;
}

function metricRow(label, value, detail) {
   if (value === null) {
      return null;
   }
   return `| ${label} | **${value}** | ${detail} |`;
}

function coverageDetail(measures, conditions) {
   const linesToCover = formatCount(measures.new_lines_to_cover);
   let detail = "";
   if (linesToCover !== null) {
      detail = `On ${linesToCover} new lines to cover`;
   }
   return conditionNote(conditions.get("new_coverage"), detail);
}

function duplicationDetail(measures, conditions) {
   const newLines = formatCount(measures.new_lines);
   let detail = "";
   if (newLines !== null) {
      detail = `On ${newLines} new lines`;
   }
   return conditionNote(conditions.get("new_duplicated_lines_density"), detail);
}

function dashboardRows(qualityGate) {
   const measures = qualityGate.measures ?? {};
   const conditions = new Map((qualityGate.conditions ?? []).map(condition => [condition.metricKey, condition]));
   const rows = [
      metricRow(
         "New issues",
         formatCount(measures.new_violations),
         conditionNote(conditions.get("new_violations"))
      ),
      metricRow("Accepted issues", formatCount(measures.new_accepted_issues), "Valid issues that were not fixed"),
      metricRow("Fixed issues", formatCount(measures.pull_request_fixed_issues), "Estimated issues fixed by this PR"),
      metricRow("Coverage on new code", formatPercent(measures.new_coverage), coverageDetail(measures, conditions)),
      metricRow("Duplications on new code", formatPercent(measures.new_duplicated_lines_density), duplicationDetail(measures, conditions)),
      metricRow(
         "Security hotspots",
         formatCount(measures.new_security_hotspots),
         conditionNote(conditions.get("new_security_hotspots"))
      )
   ];
   return rows.filter(row => row !== null);
}

function dashboardMetrics(qualityGate) {
   const measures = qualityGate?.measures ?? {};
   const conditions = new Map((qualityGate?.conditions ?? []).map(condition => [condition.metricKey, condition]));
   const linesToCover = formatCount(measures.new_lines_to_cover);
   const newLines = formatCount(measures.new_lines);
   const coverageNotes = [];
   if (linesToCover !== null) {
      coverageNotes.push(`${linesToCover} lines to cover`);
   }
   const duplicationNotes = [];
   if (newLines !== null) {
      duplicationNotes.push(`${newLines} new lines`);
   }
   return [
      { label: "New issues", value: formatCount(measures.new_violations), condition: conditions.get("new_violations"), notes: [] },
      { label: "Accepted", value: formatCount(measures.new_accepted_issues), notes: ["not fixed"] },
      { label: "Fixed issues (est.)", value: formatCount(measures.pull_request_fixed_issues), tone: "ok", notes: ["fixed by this PR"] },
      { label: "Coverage", value: formatPercent(measures.new_coverage), condition: conditions.get("new_coverage"), notes: coverageNotes },
      { label: "Duplications", value: formatPercent(measures.new_duplicated_lines_density), condition: conditions.get("new_duplicated_lines_density"), notes: duplicationNotes },
      { label: "Security hotspots", value: formatCount(measures.new_security_hotspots), condition: conditions.get("new_security_hotspots"), notes: [] }
   ].filter(metric => metric.value !== null);
}

function cardColor(metric) {
   if (metric.condition?.status === "ERROR") {
      return SVG_COLORS.error;
   }
   if (metric.tone === "ok" || metric.condition?.status === "OK") {
      return SVG_COLORS.ok;
   }
   return SVG_COLORS.neutral;
}

function cardDetail(metric) {
   const parts = [...metric.notes];
   const threshold = formatThreshold(metric.condition);
   if (threshold) {
      parts.push(threshold);
   }
   return parts.join(" · ");
}

function svgText(x, y, size, fill, weight, content) {
   return `<text x="${x}" y="${y}" font-family="Segoe UI,Helvetica,Arial,sans-serif" font-size="${size}" font-weight="${weight}" fill="${fill}">${escapeHtml(content)}</text>`;
}

/**
 * Render the SonarQube quality-gate dashboard as an inline SVG image.
 *
 * GitHub strips inline <svg> from comments and blocks data: image URIs, so callers publish the
 * returned markup as an SVG asset and embed it with an image URL.
 *
 * @param {object} qualityGate Normalized quality-gate object.
 * @returns {string} Standalone SVG document.
 */
export function renderDashboardSvg(qualityGate) {
   const metrics = dashboardMetrics(qualityGate);
   if (metrics.length === 0) {
      throw new Error("No quality-gate measures available to render the dashboard");
   }
   const cards = [];
   for (const [index, metric] of metrics.entries()) {
      const column = index % DASHBOARD_COLUMNS;
      const row = Math.floor(index / DASHBOARD_COLUMNS);
      const x = DASHBOARD_PADDING + column * (DASHBOARD_CARD_WIDTH + DASHBOARD_GAP);
      const y = DASHBOARD_PADDING + row * (DASHBOARD_CARD_HEIGHT + DASHBOARD_GAP);
      const titleY = y + DASHBOARD_TITLE_OFFSET;
      const valueY = y + DASHBOARD_VALUE_OFFSET;
      const detailY = y + DASHBOARD_DETAIL_OFFSET;
      const detail = cardDetail(metric);
      const accent = cardColor(metric);
      cards.push(
         `<rect x="${x}" y="${y}" width="${DASHBOARD_CARD_WIDTH}" height="${DASHBOARD_CARD_HEIGHT}" rx="${DASHBOARD_RADIUS}" fill="${SVG_COLORS.background}" stroke="${SVG_COLORS.border}" stroke-width="1"/>`,
         `<rect x="${x}" y="${y}" width="${DASHBOARD_ACCENT_WIDTH}" height="${DASHBOARD_CARD_HEIGHT}" rx="${DASHBOARD_ACCENT_RADIUS}" fill="${accent}"/>`,
         svgText(x + DASHBOARD_TEXT_INSET, titleY, DASHBOARD_TITLE_SIZE, SVG_COLORS.title, "600", metric.label),
         svgText(x + DASHBOARD_TEXT_INSET, valueY, DASHBOARD_VALUE_SIZE, accent, "700", metric.value)
      );
      if (detail) {
         cards.push(svgText(x + 16, detailY, DASHBOARD_DETAIL_SIZE, SVG_COLORS.detail, "400", detail));
      }
   }
   const rows = Math.max(1, Math.ceil(metrics.length / DASHBOARD_COLUMNS));
   const height = DASHBOARD_PADDING * 2 + rows * DASHBOARD_CARD_HEIGHT + (rows - 1) * DASHBOARD_GAP;
   const status = qualityGate?.status ?? "";
   let statusColor;
   if (status === "OK") {
      statusColor = SVG_COLORS.ok;
   } else if (status === "ERROR") {
      statusColor = SVG_COLORS.error;
   } else {
      statusColor = SVG_COLORS.neutral;
   }
   const title = `SonarQube quality gate: ${status || "unknown"}`;
   return [
      `<svg xmlns="${DASHBOARD_SVG_NS}" width="${DASHBOARD_WIDTH}" height="${height}" viewBox="0 0 ${DASHBOARD_WIDTH} ${height}" role="img" aria-label="${escapeHtml(title)}">`,
      `<title>${escapeHtml(title)}</title>`,
      `<rect width="${DASHBOARD_WIDTH}" height="${height}" rx="${DASHBOARD_RADIUS}" fill="${SVG_COLORS.background}"/>`,
      `<rect x="${DASHBOARD_INNER_OFFSET}" y="${DASHBOARD_INNER_OFFSET}" width="${DASHBOARD_WIDTH - DASHBOARD_BORDER}" height="${height - DASHBOARD_BORDER}" rx="${DASHBOARD_RADIUS}" fill="none" stroke="${statusColor}" stroke-width="${DASHBOARD_BORDER_STROKE}"/>`,
      ...cards,
      "</svg>",
      ""
   ].join("\n");
}

export function qualityGateLines(qualityGate) {
   if (!qualityGate?.measures) {
      return [];
   }
   const rows = dashboardRows(qualityGate);
   if (rows.length === 0) {
      return [];
   }
   return [
      "| Quality gate metric | Value | Details |",
      "| --- | ---: | --- |",
      ...rows
   ];
}

export function normalizeSonarQualityGate({ measuresResponse, statusResponse }) {
   const measures = {};
   // The Web API wraps measures in `component`; older fixtures may provide the list at top level.
   const entries = measuresResponse?.component?.measures ?? measuresResponse?.measures ?? [];
   for (const entry of entries) {
      const value = entry.value ?? entry.period?.value;
      if (entry.metric && value !== undefined) {
         measures[entry.metric] = value;
      }
   }
   const projectStatus = statusResponse?.projectStatus ?? {};
   return {
      status: projectStatus.status ?? null,
      conditions: projectStatus.conditions ?? [],
      measures
   };
}

function projectKeyFromLine(rawLine) {
   const line = rawLine.trim();
   if (!line || line.startsWith("#")) {
      return null;
   }
   const separator = line.indexOf("=");
   if (separator > 0 && line.slice(0, separator).trim() === "sonar.projectKey") {
      return line.slice(separator + 1).trim();
   }
   return null;
}

export function readProjectKey(propertiesText) {
   for (const rawLine of String(propertiesText ?? "").split(/\r?\n/)) {
      const projectKey = projectKeyFromLine(rawLine);
      if (projectKey) {
         return projectKey;
      }
   }
   throw new Error("sonar.projectKey is missing from sonar-project.properties");
}

function sonarRequest(target, { token, pfx, passphrase }) {
   let transport = httpsRequest;
   if (target.protocol === "http:") {
      transport = httpRequest;
   }
   const credentials = Buffer.from(token + ":").toString("base64");
   const headers = {
      Accept: "application/json",
      Authorization: `Basic ${credentials}`,
      "User-Agent": "build-tools-sonar-pr-comment"
   };
   const options = { headers, method: "GET", timeout: SONAR_API_TIMEOUT_MS };
   if (target.protocol === "https:" && pfx) {
      options.pfx = pfx;
      options.passphrase = passphrase;
   }

   return new Promise((resolve, reject) => {
      const request = transport(target, options, response => {
         const chunks = [];
         response.on("data", chunk => chunks.push(chunk));
         response.on("end", () => {
            if (response.statusCode < HTTP_STATUS_OK_MIN || response.statusCode >= HTTP_STATUS_OK_MAX) {
               reject(new Error(`SonarQube API request failed with HTTP ${response.statusCode}`));
               return;
            }
            try {
               resolve(JSON.parse(Buffer.concat(chunks).toString("utf8")));
            } catch {
               reject(new Error("SonarQube API returned invalid JSON"));
            }
         });
      });
      request.on("timeout", () => request.destroy(new Error("SonarQube API request timed out")));
      request.on("error", reject);
      request.end();
   });
}

function sonarApiUrl(hostUrl, endpoint, params) {
   let base = `${hostUrl}/`;
   if (hostUrl.endsWith("/")) {
      base = hostUrl;
   }
   const target = new URL(endpoint, base);
   for (const [key, value] of Object.entries(params)) {
      target.searchParams.set(key, String(value));
   }
   return target;
}

function readSonarTls(certPath, passphrase) {
   if (certPath && existsSync(certPath)) {
      return { pfx: readFileSync(certPath), passphrase };
   }
   return {};
}

export async function fetchSonarQualityGate(config) {
   const { hostUrl, token, projectKey, prNumber, certPath, passphrase } = config;
   const tls = readSonarTls(certPath, passphrase);
   const auth = { token, ...tls };
   const measuresUrl = sonarApiUrl(hostUrl, "api/measures/component", {
      component: projectKey,
      metricKeys: SONAR_METRIC_KEYS.join(","),
      pullRequest: prNumber
   });
   const statusUrl = sonarApiUrl(hostUrl, "api/qualitygates/project_status", {
      projectKey,
      pullRequest: prNumber
   });
   const measuresResponse = await sonarRequest(measuresUrl, auth);
   let statusResponse = null;
   try {
      statusResponse = await sonarRequest(statusUrl, auth);
   } catch {
      statusResponse = null;
   }
   return normalizeSonarQualityGate({ measuresResponse, statusResponse });
}

export function dashboardPublishMode(env = process.env) {
   if (env.SONAR_DASHBOARD_MODE) {
      return env.SONAR_DASHBOARD_MODE;
   }
   if (env.SONAR_DASHBOARD_PAGE_URL) {
      return "pages";
   }
   return "raw";
}

function dashboardVersion(headSha, env) {
   return `${String(headSha).slice(0, DASHBOARD_VERSION_HASH_LENGTH)}-${env.GITHUB_RUN_ID ?? Date.now()}`;
}

function githubPagesUrl(env, prNumber, version) {
   let end = env.SONAR_DASHBOARD_PAGE_URL.length;
   while (end > 0 && env.SONAR_DASHBOARD_PAGE_URL.charAt(end - 1) === "/") {
      end -= 1;
   }
   const pageUrl = env.SONAR_DASHBOARD_PAGE_URL.slice(0, end);
   return `${pageUrl}/pr-${prNumber}.svg?v=${version}`;
}

function isRefConflict(error) {
   return error?.status === HTTP_STATUS_CONFLICT || error?.status === HTTP_STATUS_UNPROCESSABLE_ENTITY;
}

async function readRawDashboardRef({ repo, token, request }) {
   try {
      const { data } = await request(
         `https://api.github.com/repos/${repo}/git/ref/${RAW_DASHBOARD_REF_NAME}`,
         { token }
      );
      return data;
   } catch (error) {
      if (error?.status === HTTP_STATUS_NOT_FOUND) {
         return null;
      }
      throw error;
   }
}

function staleDashboardPaths(treeEntries, prNumber, keepPath) {
   const prefix = `${RAW_DASHBOARD_DIRECTORY}/pr-${prNumber}-`;
   return treeEntries
      .filter(entry => entry.type === "blob" && entry.path?.startsWith(prefix) && entry.path.endsWith(".svg") && entry.path !== keepPath)
      .map(entry => entry.path);
}

async function createSingleDashboardCommit({ repo, token, request, prNumber, svg, path }) {
   const reference = await readRawDashboardRef({ repo, token, request });
   const parentSha = reference?.object?.sha ?? null;
   let baseTreeSha = null;
   let treeEntries = [];
   if (parentSha) {
      const parentCommit = await request(`https://api.github.com/repos/${repo}/git/commits/${parentSha}`, { token });
      baseTreeSha = parentCommit.data.tree.sha;
      const baseTree = await request(`https://api.github.com/repos/${repo}/git/trees/${baseTreeSha}?recursive=1`, { token });
      treeEntries = baseTree.data.tree ?? [];
   }

   const blob = await request(`https://api.github.com/repos/${repo}/git/blobs`, {
      token,
      method: "POST",
      body: { content: Buffer.from(svg, "utf8").toString("base64"), encoding: "base64" }
   });
   const deletions = staleDashboardPaths(treeEntries, prNumber, path).map(stalePath => ({
      path: stalePath,
      mode: "100644",
      type: "blob",
      sha: null
   }));
   const treeBody = {
      tree: [
         ...deletions,
         { path, mode: "100644", type: "blob", sha: blob.data.sha }
      ]
   };
   if (baseTreeSha) {
      treeBody.base_tree = baseTreeSha;
   }
   const tree = await request(`https://api.github.com/repos/${repo}/git/trees`, {
      token,
      method: "POST",
      body: treeBody
   });
   const commitBody = {
      message: `chore: update SonarQube dashboard for PR #${prNumber}`,
      tree: tree.data.sha
   };
   if (parentSha) {
      commitBody.parents = [parentSha];
   }
   const commit = await request(`https://api.github.com/repos/${repo}/git/commits`, {
      token,
      method: "POST",
      body: commitBody
   });
   if (parentSha) {
      await request(`https://api.github.com/repos/${repo}/git/refs/${RAW_DASHBOARD_REF_NAME}`, {
         token,
         method: "PATCH",
         body: { sha: commit.data.sha, force: false }
      });
   } else {
      await request(`https://api.github.com/repos/${repo}/git/refs`, {
         token,
         method: "POST",
         body: { ref: RAW_DASHBOARD_REF, sha: commit.data.sha }
      });
   }
   return commit.data.sha;
}

export async function publishRawDashboard({
   repo,
   token,
   prNumber,
   svg,
   version,
   request = githubRequest,
   maxAttempts = RAW_DASHBOARD_MAX_ATTEMPTS
}) {
   const path = `${RAW_DASHBOARD_DIRECTORY}/pr-${prNumber}-${version}.svg`;
   let lastError = null;
   for (let attempt = 0; attempt < maxAttempts; attempt += 1) {
      try {
         const commitSha = await createSingleDashboardCommit({ repo, token, request, prNumber, svg, path });
         return `https://raw.githubusercontent.com/${repo}/${commitSha}/${path}`;
      } catch (error) {
         if (!isRefConflict(error)) {
            throw error;
         }
         lastError = error;
      }
   }
   throw lastError ?? new Error("Unable to publish SonarQube dashboard");
}

async function publishDashboard({ repo, token, prNumber, headSha, svg, env = process.env }) {
   const mode = dashboardPublishMode(env);
   const version = dashboardVersion(headSha, env);
   if (mode === "off") {
      return null;
   }
   if (mode === "pages" && env.SONAR_DASHBOARD_PAGE_URL) {
      // The calling workflow publishes the SVG to its GitHub Pages site before this step.
      return githubPagesUrl(env, prNumber, version);
   }
   const rawUrl = await publishRawDashboard({ repo, token, prNumber, svg, version });
   return `${rawUrl}?v=${version}`;
}

function githubHeaders(token) {
   return {
      Accept: "application/vnd.github+json",
      Authorization: `Bearer ${token}`,
      "X-GitHub-Api-Version": API_VERSION,
      "User-Agent": "vfrnav-sonar-pr-comment"
   };
}

async function githubRequest(url, { token, method = "GET", body } = {}) {
   const headers = githubHeaders(token);
   let payload;
   if (body !== undefined) {
      headers["Content-Type"] = "application/json";
      payload = JSON.stringify(body);
   }

   const response = await fetch(url, { method, headers, body: payload });
   if (!response.ok) {
      const detail = await response.text();
      const error = new Error(`GitHub API ${method} ${url} returned ${response.status}: ${detail.slice(0, MAX_ERROR_DETAIL_LENGTH)}`);
      error.status = response.status;
      throw error;
   }

   const text = await response.text();
   let data = null;
   if (text) {
      data = JSON.parse(text);
   }
   return { data, link: response.headers.get("link") };
}

function nextLink(linkHeader) {
   if (!linkHeader) {
      return null;
   }
   for (const part of linkHeader.split(",")) {
      if (part.includes('rel="next"')) {
         return part.split(";")[0].trim().replace(/^<|>$/g, "");
      }
   }
   return null;
}

async function listCheckRuns(repo, sha, token) {
   const url = `https://api.github.com/repos/${repo}/commits/${sha}/check-runs?per_page=${PER_PAGE}&filter=all`;
   const { data } = await githubRequest(url, { token });
   return data.check_runs ?? [];
}

function parseWaitInteger(value, fallback, minimum) {
   const parsed = Number.parseInt(value ?? String(fallback), 10);
   if (Number.isFinite(parsed) && parsed >= minimum) {
      return parsed;
   }
   return fallback;
}

function waitForTimeout(delayMs) {
   return new Promise(resolve => {
      setTimeout(resolve, delayMs);
   });
}

async function pollForSonarCheckRun({ repo, sha, token, remaining, delayMs }) {
   const runs = await listCheckRuns(repo, sha, token);
   const [latest] = runs
      .filter(run => run.name === SONAR_CHECK_NAME || run.name.endsWith(`] ${SONAR_CHECK_NAME}`))
      .sort((left, right) => (right.id ?? 0) - (left.id ?? 0));
   if (latest?.status === "completed") {
      return latest;
   }
   if (remaining <= 1) {
      return null;
   }
   await waitForTimeout(delayMs);
   return pollForSonarCheckRun({ repo, sha, token, delayMs, remaining: remaining - 1 });
}

async function findSonarCheckRun(repo, sha, token, { attempts = DEFAULT_ATTEMPTS, delayMs = DEFAULT_DELAY_MS } = {}) {
   return pollForSonarCheckRun({ repo, sha, token, delayMs, remaining: attempts });
}

async function collectAnnotations(url, token, annotations) {
   const { data, link } = await githubRequest(url, { token });
   annotations.push(...data);
   const next = nextLink(link);
   if (!next) {
      return annotations;
   }
   return collectAnnotations(next, token, annotations);
}

async function listAnnotations(repo, checkRunId, token) {
   const url = `https://api.github.com/repos/${repo}/check-runs/${checkRunId}/annotations?per_page=${PER_PAGE}`;
   return collectAnnotations(url, token, []);
}

async function findMatchingComment(url, token) {
   const { data, link } = await githubRequest(url, { token });
   const existing = data.find(comment => String(comment.body ?? "").includes(COMMENT_MARKER));
   if (existing) {
      return existing;
   }
   const next = nextLink(link);
   if (!next) {
      return null;
   }
   return findMatchingComment(next, token);
}

async function findExistingComment(repo, prNumber, token) {
   const url = `https://api.github.com/repos/${repo}/issues/${prNumber}/comments?per_page=${PER_PAGE}`;
   return findMatchingComment(url, token);
}

async function upsertComment(repo, prNumber, token, body) {
   const existing = await findExistingComment(repo, prNumber, token);
   if (existing) {
      await githubRequest(`https://api.github.com/repos/${repo}/issues/comments/${existing.id}`, {
         token,
         method: "PATCH",
         body: { body }
      });
      return "updated";
   }

   await githubRequest(`https://api.github.com/repos/${repo}/issues/${prNumber}/comments`, {
      token,
      method: "POST",
      body: { body }
   });
   return "created";
}

async function main() {
   const token = process.env.GITHUB_TOKEN;
   const repo = process.env.GITHUB_REPOSITORY;
   const prNumber = process.env.PR_NUMBER;
   const headSha = process.env.HEAD_SHA;

   if (!token || !repo || !prNumber || !headSha) {
      throw new Error("GITHUB_TOKEN, GITHUB_REPOSITORY, PR_NUMBER and HEAD_SHA are required");
   }

   const checkRun = await findSonarCheckRun(repo, headSha, token, {
      attempts: parseWaitInteger(process.env.SONAR_CHECK_WAIT_ATTEMPTS, DEFAULT_ATTEMPTS, 1),
      delayMs: parseWaitInteger(process.env.SONAR_CHECK_WAIT_DELAY_MS, DEFAULT_DELAY_MS, 0)
   });

   if (!checkRun) {
      throw new Error(`No completed "${SONAR_CHECK_NAME}" check run found for ${headSha}`);
   }

   const annotations = await listAnnotations(repo, checkRun.id, token);
   let qualityGate = null;
   const sonarHostUrl = process.env.SONAR_HOST_URL;
   const sonarToken = process.env.SONAR_TOKEN;
   if (sonarHostUrl && sonarToken) {
      try {
         const projectKey = process.env.SONAR_PROJECT_KEY || readProjectKey(readFileSync("sonar-project.properties", "utf8"));
         qualityGate = await fetchSonarQualityGate({
            hostUrl: sonarHostUrl,
            token: sonarToken,
            certPath: process.env.SONAR_CERT_PATH,
            passphrase: process.env.SONAR_CERT_PWD,
            projectKey,
            prNumber
         });
      } catch (error) {
         process.stderr.write(`SonarQube metrics unavailable: ${error.message}\n`);
      }
   }

   let dashboardUrl = null;
   if (qualityGate) {
      try {
         dashboardUrl = await publishDashboard({
            repo,
            token,
            prNumber,
            headSha,
            svg: renderDashboardSvg(qualityGate)
         });
      } catch (error) {
         process.stderr.write(`SonarQube dashboard image unavailable: ${error.message}\n`);
      }
   }

   const body = renderComment({ conclusion: checkRun.conclusion, annotations, qualityGate, dashboardUrl });
   const action = await upsertComment(repo, prNumber, token, body);
   process.stdout.write(
      `${action} SonarQube PR comment on #${prNumber}: ${annotations.length} issue(s), check run ${checkRun.id}\n`
   );
}

const invokedDirectly =
   process.argv[1] !== undefined && import.meta.url === pathToFileURL(process.argv[1]).href;

if (invokedDirectly) {
   try {
      await main();
   } catch (error) {
      process.stderr.write(`${error.stack ?? error}\n`);
      process.exitCode = 1;
   }
}
