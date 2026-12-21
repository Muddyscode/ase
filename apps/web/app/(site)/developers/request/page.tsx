import type { Metadata } from "next";
import { InnerPage } from "../../../_components/InnerPage";
import "../../../sign-in/signin.css";
import { RequestForm } from "./RequestForm";
import "./request.css";

export const metadata: Metadata = {
  title: "Request API access",
  description: "Ask for sandbox access to the Àṣẹ API for your agent.",
};

/** Screen 52: anyone can ask, with no account. A person reads each request. */
export default function RequestAccessPage() {
  return (
    <InnerPage
      path="/developers"
      title="Request API access."
      lede="Tell us what your agent will pay for. A person reads every request, and approved builders get a sandbox with fake money and their first key."
    >
      <section className="section section--tight">
        <div className="wrap">
          <div className="rq-card rise">
            <RequestForm />
          </div>
        </div>
      </section>
    </InnerPage>
  );
}
