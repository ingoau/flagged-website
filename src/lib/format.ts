/** "2026-07-25 18:53 UTC" */
export function formatTimestamp(iso: string | null): string {
    if (!iso) return "";
    return `${iso.slice(0, 10)} ${iso.slice(11, 16)} UTC`;
}

export function slackProfileUrl(slackId: string): string {
    return `https://hackclub.enterprise.slack.com/team/${encodeURIComponent(slackId)}`;
}

export const SOURCE_LABELS = {
    website: "website",
    airtable: "old website",
    zite: "zite form",
} as const;
