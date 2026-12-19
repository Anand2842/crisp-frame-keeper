import type { Metadata } from "next";
import "./styles.css";

export const metadata: Metadata = {
  title: "AIASA Assessments",
  description: "Invitation-only assessments of the All India Agricultural Students Association.",
  robots: { index: false, follow: false },
};

export default function RootLayout({ children }: Readonly<{ children: React.ReactNode }>) {
  return <html lang="en"><body>{children}</body></html>;
}
