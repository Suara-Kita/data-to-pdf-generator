import type { Metadata } from 'next';

export const metadata: Metadata = {
  title: 'Data to PDF Generator',
  description: 'Generate PDF reports from voter interaction data',
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en">
      <body>{children}</body>
    </html>
  );
}
