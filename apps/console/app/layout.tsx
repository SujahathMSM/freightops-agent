import Link from "next/link";
import "./globals.css";

export const metadata = { title: "FreightOps console" };

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en">
      <body>
        <header className="top">
          <strong>FreightOps</strong>
          <nav>
            <Link href="/">Invoice queue</Link>
            <Link href="/memory">Customers &amp; memory</Link>
          </nav>
        </header>
        <main>{children}</main>
      </body>
    </html>
  );
}
