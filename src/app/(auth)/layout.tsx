import { Wordmark } from "@/components/brand";
import { TrailReset } from "@/components/layout/back-button";

export default function AuthLayout({ children }: { children: React.ReactNode }) {
  return (
    <div className="flex min-h-screen items-center justify-center bg-paper px-4">
      <TrailReset />
      <div className="w-full max-w-md">
        <div className="mb-5 flex justify-center">
          <Wordmark size={30} />
        </div>
        <div className="rounded border border-line bg-white p-6 shadow-xs">{children}</div>
      </div>
    </div>
  );
}
