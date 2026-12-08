import { SbUser } from '../../../common/users/sb-user'
import { ReportHistory } from '../../games/report-history'

export interface AdminReportsPageProps {
  user: SbUser
}

export function AdminReportsPage({ user }: AdminReportsPageProps) {
  return <ReportHistory variant='full' userId={user.id} />
}
