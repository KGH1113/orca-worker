import { useActionState } from "react";
import { ApiFailure } from "../state/api.ts";
import { Gate } from "./gate.tsx";

export function SignIn({ onSubmit }: { onSubmit: (passphrase: string) => Promise<void> }) {
  const [problem, submit, busy] = useActionState(async (_previous: string, form: FormData) => {
    try {
      await onSubmit(String(form.get("passphrase") ?? ""));
      return "";
    } catch (error) {
      return explain(error);
    }
  }, "");

  return (
    <Gate title="orca-worker">
      <form action={submit}>
        <label htmlFor="passphrase">패스프레이즈</label>
        <input
          id="passphrase"
          name="passphrase"
          type="password"
          autoComplete="current-password"
          aria-describedby="problem"
          aria-invalid={problem !== ""}
          // biome-ignore lint/a11y/noAutofocus: the only control on the page.
          autoFocus
          required
        />
        <p id="problem" className="problem" role="alert">
          {problem}
        </p>
        <button type="submit" className="primary" disabled={busy}>
          {busy ? "확인하는 중" : "로그인"}
        </button>
      </form>
    </Gate>
  );
}

function explain(error: unknown): string {
  if (!(error instanceof ApiFailure)) return "서버에 연결할 수 없습니다.";
  if (error.status === 401) return "패스프레이즈가 맞지 않습니다.";
  if (error.status === 429) {
    return `너무 많이 틀렸습니다. ${error.retryAfterS ?? 300}초 뒤에 다시 시도하세요.`;
  }
  return "로그인하지 못했습니다. 페이지를 새로 고친 뒤 다시 시도하세요.";
}
