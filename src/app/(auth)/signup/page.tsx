import { redirect } from "next/navigation";

// This CRM is provisioned for one client. Public account creation is disabled.
export default function SignupPage() {
  redirect("/login");
}
