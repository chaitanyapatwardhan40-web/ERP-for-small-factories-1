export const metadata = { title: "Payment received" };

/** Where a card payment lands after Stripe: a plain thank-you; the payment itself posts through the webhook. */
export default async function PaidPage({ searchParams }: { searchParams: Promise<{ invoice?: string }> }) {
  const { invoice } = await searchParams;
  return (
    <div className="mx-auto max-w-md rounded border border-line bg-white p-6">
      <h1 className="text-lg font-medium">Thank you</h1>
      <p className="mt-2 text-sm text-ink-2">Your payment{invoice ? ` for ${invoice}` : ""} was received. A receipt comes from the card processor; the invoice shows as paid once the payment clears, usually within a minute.</p>
    </div>
  );
}
