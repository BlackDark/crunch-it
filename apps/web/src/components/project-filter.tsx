import { useQuery } from "@tanstack/solid-query";
import { type Project, projectsQuery } from "../lib/api.ts";
import { m } from "../paraglide/messages.js";
import { Select } from "./ui/select.tsx";

/**
 * The Projects the viewer sees, for a page's Project filter, and the one the
 * address picks. The list never holds the page: while it loads or after it
 * fails, the address's Project applies as it is and the filter names it by
 * its id; once it loads, a Project the viewer no longer sees falls back to
 * all of them.
 */
export function useProjectFilter(id: () => number | undefined) {
  const list = useQuery(() => projectsQuery());
  const projects = (): Project[] => (list.isSuccess ? list.data : []);
  const project = () => projects().find((p) => p.id === id());
  return {
    projects,
    project,
    /** The Project the page's data is read for; undefined for all of them. */
    id: () => (list.isSuccess ? project()?.id : id()),
  };
}

/**
 * Picks one Project, or all of them. Disabled until the list has loaded, so a
 * failed read cannot strand the viewer on all Projects with no way back.
 */
export function ProjectSelect(props: {
  projects: Project[];
  value: number | undefined;
  onChange: (id: number | undefined) => void;
  class?: string;
}) {
  const list = useQuery(() => projectsQuery());
  return (
    <Select
      disabled={!list.isSuccess}
      label={m.col_project()}
      value={String(props.value ?? "all")}
      onChange={(value) =>
        props.onChange(value === "all" ? undefined : Number(value))
      }
      options={[
        { value: "all", label: m.all_projects() },
        ...props.projects.map((p) => ({
          value: String(p.id),
          label: p.path,
          mono: true,
        })),
        // While the list loads or after it fails, the address's Project
        // still applies: name it by id rather than show all Projects.
        ...(props.value !== undefined &&
        !props.projects.some((p) => p.id === props.value)
          ? [
              {
                value: String(props.value),
                label: m.project_by_id({ id: String(props.value) }),
              },
            ]
          : []),
      ]}
      class={props.class ?? "w-full sm:w-48"}
    />
  );
}
