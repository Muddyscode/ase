import type { ReactNode } from "react";
import { Footer } from "./Footer";
import { SiteHeader } from "./SiteHeader";

/** Every inner site page: the shared header, a short hero, the body, the footer. */
export function InnerPage({
  path,
  title,
  lede,
  children,
  close = true,
}: {
  path: string;
  title: string;
  lede: string;
  children: ReactNode;
  close?: boolean;
}) {
  return (
    <>
      <SiteHeader current={path} />
      <main id="top" className="inner">
        <section className="inner-hero">
          <div className="inner-glow" aria-hidden="true" />
          <div className="wrap stack">
            <h1>{title}</h1>
            <p className="lede">{lede}</p>
          </div>
        </section>
        {children}
      </main>
      <Footer close={close} />
    </>
  );
}

/** A titled block of plain prose inside an inner page. */
export function Block({
  title,
  children,
  id,
}: {
  title: string;
  children: ReactNode;
  id?: string;
}) {
  return (
    <section className="section section--tight" id={id}>
      <div className="wrap block rise">
        <h2>{title}</h2>
        <div className="block-body">{children}</div>
      </div>
    </section>
  );
}
