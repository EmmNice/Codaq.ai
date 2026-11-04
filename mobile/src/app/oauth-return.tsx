import { router } from "expo-router";
import { useEffect } from "react";
import { Center, Spinner } from "@/components/ui";

/**
 * codaq://oauth-return: where the GitHub/GitLab sign-in hands control back to the app. The
 * sign-in code (lib/integrations.ts signInWithGit) reads the result itself; this screen only
 * steps back to where the customer started, so the router never shows "page not found".
 */
export default function OAuthReturn() {
  useEffect(() => {
    const id = setTimeout(() => (router.canGoBack() ? router.back() : router.replace("/")), 0);
    return () => clearTimeout(id);
  }, []);
  return (
    <Center>
      <Spinner />
    </Center>
  );
}
