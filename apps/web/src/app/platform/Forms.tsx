'use client';
import { useActionState } from 'react';
import { errorText } from '../../server/messages';
import { createBuildingAction, inviteManagerAction, type PlatformState } from '../actions';

/** The link is shown here once, because no email is sent, and cannot be read again. */
function Result({ state }: { state: PlatformState }) {
  if (state.error)
    return (
      <p className="msg err" role="alert">
        {errorText(state.error)}
      </p>
    );
  if (!state.link) return null;
  return (
    <p className="msg ok" role="status">
      Give this link to {state.email}. It is shown once, works once and expires in 7 days:
      <br />
      <code style={{ overflowWrap: 'anywhere' }}>{state.link}</code>
    </p>
  );
}

function Text(props: {
  id: string;
  name: string;
  label: string;
  max: number;
  type?: string;
  value: string | undefined;
}) {
  return (
    <div className="field">
      <label htmlFor={props.id}>{props.label}</label>
      <input
        className="in"
        id={props.id}
        name={props.name}
        type={props.type ?? 'text'}
        required
        maxLength={props.max}
        autoComplete="off"
        defaultValue={props.value}
      />
    </div>
  );
}

export function CreateBuilding({ csrf }: { csrf: string }) {
  const [state, run, pending] = useActionState(createBuildingAction, {});
  const v = state.values;
  return (
    <div>
      <form action={run} className="row">
        <input type="hidden" name="csrf" value={csrf} />
        <Text
          id="organisation"
          name="organisation"
          label="Organisation"
          max={120}
          value={v?.organisation}
        />
        <Text id="building" name="building" label="Building" max={120} value={v?.building} />
        <Text id="gate" name="gate" label="First gate" max={60} value={v?.gate ?? 'Main gate'} />
        <Text
          id="managerName"
          name="managerName"
          label="Manager's name"
          max={80}
          value={v?.managerName}
        />
        <Text
          id="email"
          name="email"
          label="Manager's email"
          type="email"
          max={254}
          value={v?.email}
        />
        <button className="btn primary wide" type="submit" disabled={pending}>
          Create building
        </button>
      </form>
      <Result state={state} />
    </div>
  );
}

export function InviteManager({
  csrf,
  buildings,
}: {
  csrf: string;
  buildings: { id: string; label: string }[];
}) {
  const [state, run, pending] = useActionState(inviteManagerAction, {});
  const v = state.values;
  return (
    <div>
      <form action={run} className="row">
        <input type="hidden" name="csrf" value={csrf} />
        <div className="field">
          <label htmlFor="buildingId">Building</label>
          {/* The key makes React keep the choice when a refused form comes back. */}
          <select
            className="in"
            id="buildingId"
            name="buildingId"
            required
            key={v?.buildingId ?? ''}
            defaultValue={v?.buildingId ?? ''}
          >
            <option value="">Choose a building</option>
            {buildings.map((b) => (
              <option key={b.id} value={b.id}>
                {b.label}
              </option>
            ))}
          </select>
        </div>
        <Text id="inviteName" name="managerName" label="Name" max={80} value={v?.managerName} />
        <Text id="inviteEmail" name="email" label="Email" type="email" max={254} value={v?.email} />
        <button className="btn primary wide" type="submit" disabled={pending}>
          Make invitation link
        </button>
      </form>
      <Result state={state} />
      <p className="mut" style={{ marginTop: 8 }}>
        If a link was lost or has expired, invite the same person to the same building again. The
        new link replaces the old one.
      </p>
    </div>
  );
}
