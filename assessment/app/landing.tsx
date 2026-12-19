import type { ReactNode } from "react";
import { exam } from "../lib/event";

// Minimal line icons (24px grid, stroke follows text colour).
const paths: Record<string, ReactNode> = {
  calendar: <><rect x="3" y="4.5" width="18" height="16.5" rx="2" /><path d="M16 2.5v4M8 2.5v4M3 10h18" /></>,
  clock: <><circle cx="12" cy="12" r="9" /><path d="M12 7v5l3.2 2" /></>,
  list: <path d="M9 6h11M9 12h11M9 18h11M4.5 6h.01M4.5 12h.01M4.5 18h.01" />,
  timer: <><circle cx="12" cy="13.5" r="7.5" /><path d="M12 10v3.5M9.5 2.5h5M18.5 6.5l1.5-1.5" /></>,
  forward: <path d="M5 12h14M13 6l6 6-6 6" />,
  check: <path d="M20 6 9 17l-5-5" />,
  laptop: <><rect x="4" y="4.5" width="16" height="11" rx="1.5" /><path d="M2 19.5h20" /></>,
  camera: <><path d="m22 8-6 4 6 4V8Z" /><rect x="2" y="6" width="14" height="12" rx="2" /></>,
  browser: <><rect x="3" y="4" width="18" height="16" rx="2" /><path d="M3 9h18M7 6.5h.01M10 6.5h.01" /></>,
  phone: <><rect x="7" y="2.5" width="10" height="19" rx="2" /><path d="M11 18.5h2" /></>,
  ai: <><path d="M12 3v2M12 19v2M3 12h2M19 12h2" /><rect x="6.5" y="6.5" width="11" height="11" rx="2" /><path d="M10 14.5l1.2-5h1.6l1.2 5M10.4 13h3.2" /></>,
  people: <><circle cx="9" cy="8" r="3.5" /><path d="M2.5 20c0-3.6 2.9-5.5 6.5-5.5s6.5 1.9 6.5 5.5M16 4.8a3.5 3.5 0 0 1 0 6.4M18 14.8c2 .6 3.5 2.3 3.5 5.2" /></>,
  window: <><rect x="3" y="4" width="18" height="16" rx="2" /><path d="M3 9h18M14 14.5l-4 0M12 12.5l-2 2 2 2" /></>,
};
export function Icon({ name }: { name: string }) {
  return <svg className="icon" viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="1.8"
    strokeLinecap="round" strokeLinejoin="round">{paths[name]}</svg>;
}

const facts: Array<[string, string, string]> = [
  ["calendar", exam.date, "Date"],
  ["clock", exam.opens, `Start by ${exam.startBy} · closes ${exam.closes}`],
  ["list", `${exam.questions} questions`, "One at a time"],
  ["timer", `${exam.secondsPerQuestion} seconds each`, `${exam.minutes} minutes in total`],
  ["forward", "No going back", "Answer before the timer ends"],
  ["check", "No negative marking", "Every answer counts"],
];
const bring: Array<[string, string]> = [["laptop", "Laptop or desktop"], ["camera", "Webcam on"], ["browser", "Chrome, Edge or Firefox"]];
const banned: Array<[string, string]> = [["phone", "Phones"], ["ai", "AI tools"], ["people", "Help from others"], ["window", "Leaving the window"]];

export function Landing({ children }: { children: ReactNode }) {
  return <main className="landing">
    <section className="landing-hero stack" aria-labelledby="landing-title">
      <img className="landing-banner" src="/aiasa-banner.png" alt={exam.organisation} width={918} height={134} />
      <div className="stack compact">
        <p className="eyebrow">By invitation only</p>
        <h1 id="landing-title">{exam.title}</h1>
      </div>
      <ul className="fact-grid">{facts.map(([icon, value, label]) => <li key={value}>
        <Icon name={icon} /><span><strong>{value}</strong><span className="muted small">{label}</span></span></li>)}</ul>
      <div className="chip-rows">
        <div><p className="chip-title">Bring</p>
          <ul className="chips">{bring.map(([icon, text]) => <li key={text}><Icon name={icon} />{text}</li>)}</ul></div>
        <div><p className="chip-title">Not allowed</p>
          <ul className="chips banned">{banned.map(([icon, text]) => <li key={text}><Icon name={icon} />{text}</li>)}</ul></div>
      </div>
      <p className="small"><a href="/guide">Read the full candidate guide</a></p>
    </section>
    <div className="landing-side">{children}</div>
  </main>;
}
