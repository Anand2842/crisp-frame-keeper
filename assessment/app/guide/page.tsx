import type { Metadata } from "next";
import { exam } from "../../lib/event";
import { Header } from "../portal";

export const metadata: Metadata = { title: "Candidate guide | AIASA Core Member Assessment" };

// Public page for candidates: everything to know before the AIASA Core Member Assessment.
const facts = [
  ["Date", exam.dateLong],
  ["Starts", exam.opens],
  ["Start by", exam.startBy + " IST"],
  ["Closes", exam.closes],
  ["Questions", `${exam.questions}, one at a time`],
  ["Time", `${exam.secondsPerQuestion} seconds per question, ${exam.minutes} minutes in total`],
];

export default function Guide() {
  return <>
    <Header />
    <main className="wrap candidate-wrap stack">
      <header className="stack compact">
        <p className="eyebrow">Candidate guide</p>
        <h1>AIASA Core Member Assessment</h1>
        <p className="muted">Read this page before the exam. It explains when the exam runs, what you need, and the rules.</p>
      </header>

      <section className="card stack" aria-labelledby="when">
        <h2 id="when">When and how long</h2>
        <div className="grid guide-facts">{facts.map(([label, value]) =>
          <div key={label} className="metric"><span className="muted small">{label}</span><strong className="guide-fact">{value}</strong></div>)}</div>
        <p>Each candidate gets 30 minutes from the moment they start, but the exam closes for everyone at <strong>{exam.closes}</strong>.
          Start by {exam.startBy} to have the full time. There is no negative marking.</p>
      </section>

      <section className="card stack" aria-labelledby="need">
        <h2 id="need">What you need</h2>
        <ul className="list">
          <li>A laptop or desktop computer. Phones and tablets are not supported. A camera is not needed.</li>
          <li>The latest Chrome, Edge or Firefox browser.</li>
          <li>A stable internet connection, a charged laptop or a power supply, and a quiet room.</li>
          <li>Your invitation email from <strong>assessments@meetpass.live</strong>. Check your spam or promotions folder if you cannot find it.</li>
        </ul>
      </section>

      <section className="card stack" aria-labelledby="join">
        <h2 id="join">Joining the exam</h2>
        <ol className="list">
          <li>At {exam.opens}, open the sign-in link in your invitation email on your laptop. The link is yours alone: do not share it.</li>
          <li>Open <strong>AIASA Core Member Assessment</strong> and select <strong>View instructions</strong>.</li>
          <li>Tick the declaration and select <strong>Start assessment</strong>.</li>
        </ol>
      </section>

      <section className="card stack" aria-labelledby="during">
        <h2 id="during">During the exam</h2>
        <ul className="list">
          <li>Questions appear one at a time. Each has <strong>55 seconds</strong>. When the time ends, the next question appears automatically.</li>
          <li><strong>You cannot go back</strong> to a question after moving on. Select your answer before its timer ends, or choose <strong>Next question</strong> when you are ready.</li>
          <li>Answers save automatically. After the last question, the exam is submitted for you. You can also submit earlier.</li>
          <li>If you are signed out, your browser closes or you lose connection, open the same invitation link again before {exam.closes} and select <strong>Resume assessment</strong>.
            Your saved answers stay and the timer does not stop. Opening the link in another browser continues the exam there and signs the old browser out.</li>
          <li>Once you submit, the exam is closed. The link will not let you take it again.</li>
          <li>The faint background text on each question is random security noise. It is not a hint or an answer key. Ignore it.</li>
        </ul>
      </section>

      <section className="card stack" aria-labelledby="rules">
        <h2 id="rules">Rules</h2>
        <ul className="list">
          <li>Complete the exam on your own. Do not use phones, other people, notes, AI tools or other websites.</li>
          <li>Keep phones and other devices off your desk.</li>
          <li>Stay in the exam window. Leaving it hides the question, and switching tabs is recorded. Copying is blocked.</li>
        </ul>
      </section>

      <section className="card stack" aria-labelledby="after">
        <h2 id="after">After the exam</h2>
        <p>Scores are not shown after the exam. The AIASA selection committee reviews every attempt and will contact shortlisted candidates about the next round.</p>
        <p className="muted">If you have a problem on the day, contact the AIASA coordinator who sent your invitation.</p>
      </section>

      <div><a className="button secondary" href="/">Back to the exam overview</a></div>
    </main>
  </>;
}
