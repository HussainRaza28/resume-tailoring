/** An application's status, as a menu that changes it. */
import { ChevronDown } from "lucide-react";
import { APP_STATUSES, type AppStatus, type Application, STATUS_LABELS } from "../lib/api";
import { saveApplication } from "../lib/store";
import Menu from "./Menu";

export function StatusDot({ status }: { status: AppStatus }) {
  return <span className="status-dot" data-status={status} aria-hidden="true" />;
}

export default function StatusMenu({ app }: { app: Application }) {
  return (
    <Menu
      label={`Status: ${STATUS_LABELS[app.status]}`}
      className="status-btn"
      align="start"
      items={APP_STATUSES.map((status) => ({
        label: STATUS_LABELS[status],
        icon: <StatusDot status={status} />,
        checked: status === app.status,
        run: () => void saveApplication({ ...app, status }),
      }))}
    >
      <StatusDot status={app.status} />
      {STATUS_LABELS[app.status]}
      <ChevronDown size={13} />
    </Menu>
  );
}
