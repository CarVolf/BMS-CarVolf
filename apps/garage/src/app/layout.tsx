import type { Metadata } from "next";
import localFont from "next/font/local";
import { GeistMono } from "geist/font/mono";
import { Toaster } from "@bms-carvolf/ui/sonner";
import "./globals.css";

// Ghost-UI typeface: SJ Pro, self-hosted. Tabular figures for money columns. See docs/design/design-system.md → Type.
const sjPro = localFont({
  variable: "--font-sj-pro",
  display: "swap",
  src: [
    { path: "./fonts/SJPro-Light.otf", weight: "300", style: "normal" },
    { path: "./fonts/SJPro-Regular.otf", weight: "400", style: "normal" },
    { path: "./fonts/SJPro-Medium.otf", weight: "500", style: "normal" },
    { path: "./fonts/SJPro-SemiBold.otf", weight: "600", style: "normal" },
    { path: "./fonts/SJPro-Bold.otf", weight: "700", style: "normal" },
  ],
  fallback: ["system-ui", "-apple-system", "Segoe UI", "sans-serif"],
});

export const metadata: Metadata = {
  title: { default: "CarVolf Garage", template: "%s · CarVolf Garage" },
  description: "Garage operating system: service, inventory and billing",
};

export default function RootLayout({ children }: LayoutProps<"/">) {
  return (
    <html
      lang="en-IN"
      data-theme="light"
      className={`${sjPro.variable} ${GeistMono.variable} h-full`}
    >
      <body className="flex min-h-full flex-col">
        {children}
        <Toaster position="bottom-right" />
      </body>
    </html>
  );
}
