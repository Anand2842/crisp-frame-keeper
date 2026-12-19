// Branded HTML email (AIASA). Email clients need tables and inline styles, so this avoids CSS classes.
const maroon = "#8a0015";
const gold = "#e8a317";
const ink = "#2a1a1c";
const muted = "#6b5a5c";

function escape(text: string) {
  return text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
}
function linkify(text: string) {
  return escape(text).replace(/https?:\/\/[^\s<]+[^\s<.,;:)]/g, (url) => `<a href="${url}" style="color:${maroon};">${url}</a>`);
}

const actions: Record<string, string> = {
  invitation: "Sign in to the assessment", resend: "Sign in to the assessment", reminder: "Sign in to the assessment",
  signin: "Sign in", submission: "Open the assessment portal", results: "View your results",
};

// The body is plain text: blank lines separate paragraphs, and consecutive "Label: value" lines become a facts table.
export function renderEmail({ kind, subject, body, url, origin }: { kind: string; subject: string; body: string; url: string; origin: string }) {
  const blocks = body.trim().split(/\n\s*\n/).map((block) => {
    const lines = block.split("\n").map((line) => line.trim()).filter(Boolean);
    const facts = lines.map((line) => line.match(/^([A-Z][A-Za-z ]{1,24}):\s+(.+)$/));
    if (lines.length > 1 && facts.every(Boolean)) {
      return `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="margin:0 0 18px;border:1px solid #eadfd3;border-left:4px solid ${gold};border-radius:6px;background:#fdfaf5;">
${facts.map((match) => `<tr><td style="padding:8px 12px;color:${muted};font-size:13px;width:34%;vertical-align:top;">${escape(match![1])}</td>
<td style="padding:8px 12px;color:${ink};font-size:15px;font-weight:600;">${linkify(match![2])}</td></tr>`).join("\n")}</table>`;
    }
    return `<p style="margin:0 0 16px;color:${ink};font-size:15px;line-height:1.55;">${lines.map(linkify).join("<br>")}</p>`;
  }).join("\n");
  const action = actions[kind] ?? "Open the assessment portal";
  const signIn = ["invitation", "resend", "reminder", "signin"].includes(kind);
  return `<!DOCTYPE html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${escape(subject)}</title></head>
<body style="margin:0;padding:0;background:#f5efe6;font-family:'Segoe UI',Arial,sans-serif;">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#f5efe6;"><tr><td align="center" style="padding:24px 12px;">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:600px;background:#ffffff;border:1px solid #eadfd3;border-radius:10px;overflow:hidden;">
<tr><td style="padding:14px 20px;background:#ffffff;"><img src="${origin}/aiasa-banner.png" width="560" alt="All India Agricultural Students Association" style="display:block;width:100%;max-width:560px;height:auto;border:0;"></td></tr>
<tr><td style="height:4px;background:${maroon};border-bottom:3px solid ${gold};font-size:0;line-height:0;">&nbsp;</td></tr>
<tr><td style="padding:26px 28px 8px;">
<h1 style="margin:0 0 18px;color:${maroon};font-size:22px;line-height:1.3;">${escape(subject)}</h1>
${blocks}
<table role="presentation" cellpadding="0" cellspacing="0" style="margin:6px 0 18px;"><tr><td style="border-radius:7px;background:${maroon};">
<a href="${escape(url)}" style="display:inline-block;padding:13px 26px;color:#ffffff;font-size:16px;font-weight:700;text-decoration:none;">${action}</a></td></tr></table>
<p style="margin:0 0 22px;color:${muted};font-size:12px;line-height:1.5;">Button not working? Copy this link into your browser:<br><a href="${escape(url)}" style="color:${maroon};word-break:break-all;">${escape(url)}</a></p>
</td></tr>
<tr><td style="padding:16px 28px;background:#fdfaf5;border-top:1px solid #eadfd3;color:${muted};font-size:12px;line-height:1.5;">
All India Agricultural Students Association · Invitation-only assessment.${signIn ? "<br>This link signs you in. Do not forward or share it." : ""}</td></tr>
</table></td></tr></table></body></html>`;
}
