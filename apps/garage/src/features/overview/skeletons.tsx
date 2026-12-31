export function StatsSkeleton() {
  return (
    <div
      role="status"
      aria-busy="true"
      aria-label="Loading"
      className="mb-4 grid grid-cols-2 gap-4 lg:grid-cols-5"
    >
      {[0, 1, 2, 3, 4].map((i) => (
        <div key={i} className={`h-[92px] rounded-xl bg-muted${i === 4 ? " col-span-2 lg:col-span-1" : ""}`} />
      ))}
    </div>
  );
}

export function BlockSkeleton({ rows }: { rows: number }) {
  return (
    <div
      role="status"
      aria-busy="true"
      aria-label="Loading"
      className="flex flex-col gap-2 p-4"
    >
      {Array.from({ length: rows }, (_, i) => (
        <div key={i} className="h-8 rounded-md bg-muted" />
      ))}
    </div>
  );
}
