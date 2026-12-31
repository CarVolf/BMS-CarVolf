import type { Metadata, Viewport } from "next";
import localFont from "next/font/local";
import "./globals.css";

// SJ Pro, the Latin subset the Android app uses (about 75 KB a weight, against 2.6 MB for the full files).
const sjPro = localFont({
  variable: "--font-sj-pro",
  display: "swap",
  src: [
    { path: "./fonts/sj_pro_regular.otf", weight: "400" },
    { path: "./fonts/sj_pro_medium.otf", weight: "500" },
    { path: "./fonts/sj_pro_semibold.otf", weight: "600" },
    { path: "./fonts/sj_pro_bold.otf", weight: "700" },
  ],
});

export const metadata: Metadata = {
  title: { default: "CarVolf", template: "%s · CarVolf" },
  description: "Book a car service at a garage near you and follow it.",
  // Sample data only: keep it out of search engines until the real API is connected.
  robots: { index: false, follow: false },
};

export const viewport: Viewport = { themeColor: "#ffd600" };

export default function RootLayout({ children }: LayoutProps<"/">) {
  return (
    <html lang="en-IN" className={sjPro.variable}>
      <body>{children}</body>
    </html>
  );
}
