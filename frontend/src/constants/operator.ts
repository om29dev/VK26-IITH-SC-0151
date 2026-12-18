const read = (value: string | undefined) => value?.trim() ?? '';

/** Whose dashboard this is, set in the frontend environment file. The person comes from the sign-in. */
export const OPERATOR = {
  team: read(import.meta.env.VITE_TEAM_NAME),
  institute: read(import.meta.env.VITE_INSTITUTE_NAME)
};
