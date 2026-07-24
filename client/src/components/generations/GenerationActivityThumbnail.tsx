interface Props {
  phase: "building" | "queued";
  large?: boolean;
}

export function GenerationActivityThumbnail({ phase, large = false }: Props) {
  return (
    <div
      className={`generation-thumbnail generation-activity-thumbnail${large ? " is-large" : ""}`}
      data-phase={phase}
      aria-hidden="true"
    >
      <span>{phase === "building" ? "Building preview" : "Waiting to build"}</span>
    </div>
  );
}
