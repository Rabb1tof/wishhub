using System.Security.Claims;
using Microsoft.AspNetCore.Authorization;
using Microsoft.AspNetCore.Mvc;
using Microsoft.AspNetCore.Mvc.Filters;

namespace WishHub.Api.Authentication;

// Anonymous reads are public. A rejected credential must trigger the client's refresh flow.
[AttributeUsage(AttributeTargets.Method)]
public sealed class OptionalViewerAttribute : AllowAnonymousAttribute, IAuthorizationFilter
{
    public void OnAuthorization(AuthorizationFilterContext context)
    {
        var http = context.HttpContext;
        if (http.Request.Headers.ContainsKey("Authorization") &&
            (http.User.Identity?.IsAuthenticated != true ||
             !Guid.TryParse(http.User.FindFirstValue(ClaimTypes.NameIdentifier), out _)))
            context.Result = new ChallengeResult();
    }
}
