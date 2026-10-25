import { useState } from "react";
import { View } from "react-native";
import { Alert, Button, Input, Text } from "@/components/ui";
import { accountApi } from "@/lib/api";
import { userMessage } from "@/lib/errors";
import { useSession } from "@/lib/session";
import { radius } from "@/lib/theme";

/** Same as the web's RestrictionNotice: what a temporary restriction means, and an appeal form. */
export function RestrictionNotice() {
  const { me } = useSession();
  const r = me?.restriction;
  const [message, setMessage] = useState("");
  const [sent, setSent] = useState<string | null>(r?.appealed ? "Your appeal was received. Our team will reply by email." : null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  if (!r) return null;
  const until = new Date(r.until).toLocaleString();

  const submit = async () => {
    setBusy(true);
    setError(null);
    try {
      setSent((await accountApi.appeal(message.trim())).message);
    } catch (e) {
      setError(userMessage(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <View style={{ marginTop: 20, padding: 16, gap: 10, borderRadius: radius["2xl"], borderWidth: 1, borderColor: "rgba(245,158,11,0.35)", backgroundColor: "rgba(245,158,11,0.06)" }}>
      <Text tone="white" weight="600" style={{ fontSize: 15 }}>{r.level === "restricted" ? "Some activity on your account is paused" : "Your account is temporarily slowed down"}</Text>
      <Text tone="slate" style={{ fontSize: 13, lineHeight: 19 }}>
        {r.level === "restricted"
          ? `New tasks, publishing and payments are paused until ${until} or until our team reviews it. You can still view and export your work.`
          : `You can run one task at a time until ${until}. This happens automatically after a burst of activity.`}
      </Text>
      {r.level === "restricted" &&
        (sent ? (
          <Alert kind="success">{sent}</Alert>
        ) : (
          <>
            {error ? <Alert>{error}</Alert> : null}
            <Input multiline value={message} onChangeText={setMessage} maxLength={2000} placeholder="Think this is a mistake? Tell us what you're building." style={{ minHeight: 88, textAlignVertical: "top" }} />
            <Button title="Send appeal" busy={busy} disabled={message.trim().length < 10} onPress={submit} />
          </>
        ))}
    </View>
  );
}
