export function initialDarkMode(savedDark: string | null, savedTheme: string | null): boolean {
  return savedDark === "true" || savedTheme === "newtheme";
}
