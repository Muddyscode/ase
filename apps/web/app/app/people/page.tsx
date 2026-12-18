import { redirect } from "next/navigation";
import { accountApi, currentWorkspace, workspaceApi } from "../../_lib/member-api";
import { Problem } from "../_components/Problem";
import { InviteForm, OpenInvitations } from "./Invitations";
import { PeopleList } from "./PeopleList";
import { rolesFor } from "./roles";
import "../_components/manage.css";

export const metadata = { title: "People · àṣẹ" };

/**
 * Screen 49: who is in the workspace and what each person may do
 * (ADR 0016, rule 5). Everyone sees the list; only owners change it, invite
 * and see emails. The API checks every one of those again.
 */
export default async function PeoplePage() {
  const [current, account] = await Promise.all([currentWorkspace(), accountApi.get()]);
  if (current === null || !account.ok) redirect("/app");
  const { workspace, role } = current;
  const isOwner = role === "owner";

  const [members, invitations] = await Promise.all([
    workspaceApi.members(workspace.id),
    isOwner ? workspaceApi.invitations(workspace.id) : Promise.resolve(null),
  ]);
  if (!members.ok) return <Problem result={members} />;
  const roles = rolesFor(workspace.audience);
  const open = invitations?.ok === true ? invitations.value.items : [];
  const nowMs = Date.now();
  const count = members.value.items.length;

  return (
    <div className="mg">
      <header className="mg-head">
        <h1 className="dash-title">{count === 1 ? "Just you, for now." : `${count} people.`}</h1>
        <p className="lede muted">
          {workspace.audience === "household"
            ? "A household has one owner and can add one approver."
            : isOwner
              ? "Who can approve, pay and see what. Each person signs in with their own email."
              : "Who can approve, pay and see what. Only owners change this."}
        </p>
      </header>

      <PeopleList
        members={members.value.items}
        me={account.value.userId}
        canManage={isOwner}
        roles={roles}
      />

      {isOwner && (
        <>
          {open.length > 0 && (
            <section className="mg-section" aria-labelledby="open-invitations">
              <h2 id="open-invitations" className="mg-panel-title">
                Waiting to join
              </h2>
              <OpenInvitations items={open} nowMs={nowMs} />
            </section>
          )}
          {invitations !== null && !invitations.ok && (
            <p className="form-error" role="alert">
              {invitations.message}
            </p>
          )}
          <section className="mg-panel" aria-labelledby="invite">
            <h2 id="invite" className="mg-panel-title">
              Invite someone
            </h2>
            <InviteForm roles={roles} />
          </section>
        </>
      )}
    </div>
  );
}
