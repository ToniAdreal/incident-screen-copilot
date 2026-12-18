import { NextResponse } from "next/server";

/** Tells the client whether OpenUI Gateway (Thesys key) is configured. */
export async function GET() {
  return NextResponse.json({
    gateway: Boolean(process.env.THESYS_API_KEY),
    monid: Boolean(process.env.MONID_API_KEY),
    nebius: Boolean(process.env.NEBIUS_API_KEY),
  });
}
