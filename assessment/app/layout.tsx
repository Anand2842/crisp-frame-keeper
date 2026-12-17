import type { Metadata } from "next";
import "./styles.css";

export const metadata: Metadata = {
  title: "Aptitude | Employee assessments",
  description: "Invitation-only employee assessments.",
  robots: { index: false, follow: false },
};

export default function RootLayout({ children }: Readonly<{ children: React.ReactNode }>) {
  return <html lang="en"><body>{children}</body></html>;
}
