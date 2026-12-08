export const dynamic = "force-dynamic";
export const metadata = { title: "Order" };

/** A company's public order page: no sign-in, no app around it. */
export default function OrderLayout({ children }: { children: React.ReactNode }) {
  return <div className="min-h-screen bg-paper">{children}</div>;
}
