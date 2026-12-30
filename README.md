[![Build](https://github.com/alx-home/build_tools/actions/workflows/build.yml/badge.svg?branch=master)](https://github.com/alx-home/build_tools/actions/workflows/build.yml)
[![Quality Gate Status](https://sonarqube.alex-home.fr/api/project_badges/measure?project=alx-home_build_tools_bd759346-c13a-4120-b868-8c04da2678dd&metric=alert_status)](https://sonarqube.alex-home.fr/dashboard?id=alx-home_build_tools_bd759346-c13a-4120-b868-8c04da2678dd)

# Build Tools

C++ build tools utilities

## Shared SonarQube PR comment action

`.github/actions/sonar-pr-comment` is a composite action used by this repository and the other
`alx-home` submodules. After a pull-request SonarQube scan it:

- reads the Community Branch Plugin check-run annotations and publishes one sticky, collapsible PR comment (outer list and per-file sections collapsed by default);
- reads the quality-gate metrics from the SonarQube Web API, including **Estimated fixed issues** (`pull_request_fixed_issues`), and renders them as Markdown plus a generated SVG dashboard;

The action requires the SonarQube scan to run in the same workflow/job first. Call it with
`if: ${{ always() && !cancelled() }}` so the comment is still published when the quality gate fails.

```yaml
- name: Publish SonarQube PR comment
  if: ${{ always() && !cancelled() }}
  uses: alx-home/build_tools/.github/actions/sonar-pr-comment@<pinned-sha>
  with:
    github-token: ${{ github.token }}
    repository: ${{ github.repository }}
    pr-number: ${{ github.event.pull_request.number }}
    head-sha: ${{ github.event.pull_request.head.sha }}
    sonar-host-url: ${{ secrets.SONAR_HOST_URL }}
    sonar-token: ${{ secrets.SONAR_TOKEN }}
    sonar-cert: ${{ secrets.SONAR_CERT }}
    sonar-cert-pwd: ${{ secrets.SONAR_CERT_PWD }}
```

Dashboard hosting (`dashboard-mode`):

- `raw` (used by the workflows): stores the SVG in the custom `refs/sonar-dashboard/artifacts` ref and embeds it through a commit-pinned `raw.githubusercontent.com/<repository>/<commit-sha>/<path>` URL (served as `image/svg+xml`). No branch or tag ref is created; old dashboards for the same PR are pruned from the latest commit while history remains reachable by commit SHA. The calling job needs `contents: write`.
- `pages`: embeds `pr-<number>.svg` from `dashboard-page-url`; the calling workflow must deploy that SVG to GitHub Pages or another static host. This avoids the `contents: write` grant.
- `off`: Markdown metrics table only, no image; the job keeps `contents: read`.

Every mode also needs `checks: read` and `pull-requests: write` for reading annotations and keeping the sticky comment.
