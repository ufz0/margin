/**
 * A user's picture when they set one, the generated colored initials circle
 * otherwise. Every avatar in the app goes through here so a profile picture
 * shows up wherever an identity does, and the generated avatar stays the
 * default for accounts without a picture.
 */
export default function UserAvatar({
  user,
  size = "",
  className = "",
  initials,
  style,
  title,
  ariaLabel,
  ariaHidden = true,
  role,
}) {
  const classes = ["avatar", size, className, user?.hasAvatar ? "has-picture" : ""]
    .filter(Boolean)
    .join(" ");
  const background =
    style ?? (user?.color ? { backgroundColor: user.color } : undefined);
  const appearance = {
    className: classes,
    style: background,
    title,
    role,
    "aria-label": ariaLabel,
    "aria-hidden": ariaHidden ? "true" : undefined,
  };

  if (user?.hasAvatar && user?.id) {
    return (
      <span {...appearance}>
        <img src={`/api/users/${user.id}/avatar`} alt="" />
      </span>
    );
  }
  return <span {...appearance}>{initials}</span>;
}