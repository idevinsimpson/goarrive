type PreviewMovement = { showOnPreview?: unknown; privateCoachLibraryCopy?: unknown; hidden?: unknown } | null | undefined;

// Applies to both still and animated unfurls, including lazy generation.
// Private-origin footage is only for the workout itself, never a separately cached preview.
export function allowsWorkoutLinkPreview(movement: PreviewMovement): boolean {
  return !!movement && movement.showOnPreview !== false && movement.privateCoachLibraryCopy !== true;
}

export function allowsGuestWorkoutMovement(movement: PreviewMovement): boolean {
  return !!movement && !(movement.privateCoachLibraryCopy === true && movement.hidden === true);
}
