/**
 * Screen 12. A wrong address and a person who is not an operator see this
 * same page (rule 48), so it says nothing about what is here.
 */
export default function NotFound() {
  return (
    <div className="gate">
      <div className="card">
        <h1>Not found</h1>
        <p className="muted">There is nothing at this address.</p>
      </div>
    </div>
  );
}
