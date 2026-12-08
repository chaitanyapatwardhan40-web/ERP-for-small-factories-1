/** The books: the one place an accountant login can change things (see main[data-look] in globals.css). */
export default function BooksLayout({ children }: { children: React.ReactNode }) {
  return <div data-area="books">{children}</div>;
}
