import React from 'react';
import ForgeReconciler, { Spinner, Text, useProductContext } from '@forge/react';
import { Workspace } from './Workspace';
import { IssueContext } from './IssueContext';

function App() {
  const context = useProductContext();
  if (!context) return <Spinner label="Opening Release Cut" />;
  if (context.moduleKey === 'release-workspace') return <Workspace />;
  const key = context.extension?.issue?.key;
  if (context.moduleKey === 'issue-readiness' && typeof key === 'string')
    return <IssueContext issueKey={key} />;
  return <Text>Open Release Cut in a Jira project or issue.</Text>;
}
ForgeReconciler.render(<App />);
