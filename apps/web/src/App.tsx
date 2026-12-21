import { Suspense, lazy } from 'react';
import { Navigate, Route, Routes } from 'react-router-dom';
import { AppShell, NotFound, PublicShell } from './ui/shell';
import { ExplainProvider } from './ui/help';
import { Loading, Toaster } from './ui/kit';
import Landing from './pages/Landing';
const SignIn = lazy(() => import('./pages/auth/SignIn'));
const SignUp = lazy(() => import('./pages/auth/SignUp'));
const Join = lazy(() => import('./pages/auth/Join'));
const Home = lazy(() => import('./pages/me/Home'));
const Verify = lazy(() => import('./pages/me/Verify'));
const Access = lazy(() => import('./pages/me/Access'));
const Security = lazy(() => import('./pages/me/Security'));
const Faucet = lazy(() => import('./pages/me/Faucet'));
const AddOrganization = lazy(() => import('./pages/me/AddOrganization'));
const Application = lazy(() => import('./pages/me/Application'));
const OrgWallet = lazy(() => import('./pages/org/OrgWallet'));
const Payroll = lazy(() => import('./pages/org/Payroll'));
const OrgPage = lazy(() => import('./pages/org/OrgPage'));
const Warrants = lazy(() => import('./pages/authority/Warrants'));
const NewWarrant = lazy(() => import('./pages/authority/NewWarrant'));
const WarrantDetail = lazy(() => import('./pages/authority/WarrantDetail'));
const Review = lazy(() => import('./pages/custodian/Review'));
const ReviewDetail = lazy(() => import('./pages/custodian/ReviewDetail'));
const Council = lazy(() => import('./pages/custodian/Council'));
const Node = lazy(() => import('./pages/custodian/Node'));
const Overview = lazy(() => import('./pages/operator/Overview'));
const Organizations = lazy(() => import('./pages/operator/Organizations'));
const CouncilAdmin = lazy(() => import('./pages/operator/CouncilAdmin'));
const Enforcement = lazy(() => import('./pages/operator/Enforcement'));
const Audit = lazy(() => import('./pages/operator/Audit'));
const ApplicationReview = lazy(() => import('./pages/operator/Applications'));
const Docs = lazy(() => import('./pages/Docs'));
const DevApps = lazy(() => import('./pages/developers/Apps'));
const DevAppDetail = lazy(() => import('./pages/developers/AppDetail'));
const DevDocs = lazy(() => import('./pages/developers/DevDocs'));
const DeveloperApps = lazy(() => import('./pages/operator/DeveloperApps'));
const Log = lazy(() => import('./pages/public/Log'));
const WarrantPage = lazy(() => import('./pages/public/WarrantPage'));
const CouncilPage = lazy(() => import('./pages/public/CouncilPage'));
const Authorities = lazy(() => import('./pages/public/Authorities'));
const Refusals = lazy(() => import('./pages/public/Refusals'));
const DenyList = lazy(() => import('./pages/public/DenyList'));
const Rules = lazy(() => import('./pages/public/Rules'));

export default function App() {
  return (
    <ExplainProvider>
    <Suspense fallback={<div className="page"><Loading lines={6} big /></div>}>
      <Routes>
        <Route path="/" element={<Landing />} />
        <Route path="/signin" element={<SignIn />} />
        <Route path="/signup" element={<SignUp />} />
        <Route path="/join/:token" element={<Join />} />

        <Route element={<AppShell />}>
          <Route path="/home" element={<Home />} />
          <Route path="/verify" element={<Verify />} />
          <Route path="/access" element={<Access />} />
          <Route path="/security" element={<Security />} />
          <Route path="/wallet" element={<Navigate to="/home" replace />} />
          <Route path="/faucet" element={<Faucet />} />
          <Route path="/organizations/new" element={<AddOrganization />} />
          <Route path="/applications/new" element={<Application />} />
          <Route path="/applications/:id" element={<Application />} />
          <Route path="/org/:orgId/wallet" element={<OrgWallet />} />
          <Route path="/org/:orgId/faucet" element={<Faucet />} />
          <Route path="/org/:orgId/payroll" element={<Payroll />} />
          <Route path="/org/:orgId" element={<OrgPage />} />
          <Route path="/org/:orgId/warrants" element={<Warrants />} />
          <Route path="/org/:orgId/warrants/new" element={<NewWarrant />} />
          <Route path="/org/:orgId/warrants/:id" element={<WarrantDetail />} />
          <Route path="/org/:orgId/review" element={<Review />} />
          <Route path="/org/:orgId/review/:id" element={<ReviewDetail />} />
          <Route path="/org/:orgId/council" element={<Council />} />
          <Route path="/org/:orgId/node" element={<Node />} />
          <Route path="/operator/:orgId" element={<Overview />} />
          <Route path="/operator/:orgId/organizations" element={<Organizations />} />
          <Route path="/operator/:orgId/council" element={<CouncilAdmin />} />
          <Route path="/operator/:orgId/enforcement" element={<Enforcement />} />
          <Route path="/operator/:orgId/audit" element={<Audit />} />
          <Route path="/operator/:orgId/applications/:id" element={<ApplicationReview />} />
          <Route path="/operator/:orgId/developers" element={<DeveloperApps />} />
          <Route path="/developers" element={<DevApps />} />
          <Route path="/developers/apps/:id" element={<DevAppDetail />} />
        </Route>

        <Route element={<PublicShell />}>
          <Route path="/public/log" element={<Log />} />
          <Route path="/public/warrants/:id" element={<WarrantPage />} />
          <Route path="/public/council" element={<CouncilPage />} />
          <Route path="/public/authorities" element={<Authorities />} />
          <Route path="/public/refusals" element={<Refusals />} />
          <Route path="/public/deny-list" element={<DenyList />} />
          <Route path="/public/rules" element={<Rules />} />
        </Route>

        <Route path="/docs" element={<Docs />} />
        <Route path="/developers/docs" element={<DevDocs />} />
        <Route path="/public" element={<Navigate to="/public/log" replace />} />
        <Route path="*" element={<NotFound />} />
      </Routes>
    </Suspense>
    <Toaster />
    </ExplainProvider>
  );
}
