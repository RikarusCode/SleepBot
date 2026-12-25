// Works out who a command is for.

const toUser = ({ id, username }) => ({ id, username });

const isAdmin = (user, { adminUserId }) => adminUserId !== null && user.id === adminUserId;

// Everyone acts for themselves. The admin can also name someone else, with a
// mention, user ID or username. Returns null if not allowed or not found.
async function resolveTarget(named, requester, guild, context) {
  if (!named) return toUser(requester);
  if (!isAdmin(requester, context)) return null;

  const id = named.match(/^(?:<@!?)?(\d+)>?$/)?.[1];
  try {
    if (id) return toUser(await context.client.users.fetch(id));
    const members = await guild.members.search({ query: named, limit: 10 });
    const match = members.find(({ user }) => user.username.toLowerCase() === named.toLowerCase());
    return match ? toUser(match.user) : null;
  } catch {
    return null;
  }
}

module.exports = { isAdmin, resolveTarget };
