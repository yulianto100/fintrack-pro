import { NextResponse } from 'next/server'

export const dynamic = 'force-dynamic'

export async function GET() {
  return NextResponse.json({
    status: 'ok',
    environment: process.env.VERCEL_ENV || process.env.NODE_ENV,
    commit: process.env.VERCEL_GIT_COMMIT_SHA || 'local',
    deploymentUrl: process.env.VERCEL_URL || null,
  })
}